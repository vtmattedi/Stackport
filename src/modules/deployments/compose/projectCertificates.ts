/* eslint-disable security/detect-non-literal-fs-filename -- reads server-owned export and deployment paths. */
import { access, mkdir, writeFile } from "fs/promises";
import path from "path";
import { config } from "../../../config/env";
import { certificateConsumers, certificateMountSource, listProjectCertificates, type CertificateConsumer } from "../../ingress/certificates/projectExports";
import { plainRecord } from "../../../shared/plainRecord";
import { dumpYamlDoc } from "./yaml";

type Service = {
  volumes?: { target?: string }[];
  configs?: { target?: string; source?: string }[];
  secrets?: { target?: string; source?: string }[];
  tmpfs?: string[];
  volumes_from?: string[];
  pid?: string;
};

export function validateCertificateMounts(config: unknown, mounts: CertificateConsumer[]): void {
  const services = (config as { services?: Record<string, Service> } | null)?.services ?? {};
  const targets = new Map<string, string[]>();
  const overlap = (a: string, b: string) => a === b || a === "/" || b === "/" || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
  const consumers = new Set(mounts.map((mount) => mount.service));
  for (const [name, service] of Object.entries(services)) {
    if (service.pid?.startsWith("service:")) throw new Error(`Service "${name}" shares a PID namespace. Use separate PID namespaces for managed certificate mounts.`);
    if (service.volumes_from?.some((source) => consumers.has(source.split(":")[0]))) {
      throw new Error(`Service "${name}" would inherit a managed certificate mount through volumes_from.`);
    }
  }
  for (const mount of mounts) {
    const service = Object.hasOwn(services, mount.service) ? Reflect.get(services, mount.service) as Service : undefined;
    if (!service) throw new Error(`Certificate consumer "${mount.service}" was not found in Compose.`);
    const reserved = targets.get(mount.service) ?? [
      ...(service.volumes ?? []).flatMap((entry) => entry.target ?? []),
      ...(service.configs ?? []).flatMap((entry) => entry.target ?? (entry.source ? `/${entry.source}` : [])),
      ...(service.secrets ?? []).flatMap((entry) => entry.target ?? (entry.source ? `/run/secrets/${entry.source}` : [])),
      ...(service.tmpfs ?? []).map((entry) => entry.split(":")[0]),
      "/run/secrets", "/run/docker.sock", "/etc/letsencrypt", "/etc/hosts", "/etc/resolv.conf", "/etc/hostname",
    ];
    if (reserved.some((target) => overlap(path.posix.normalize(target), mount.target))) {
      throw new Error(`Certificate mount "${mount.target}" conflicts with another mount or a reserved path on "${mount.service}".`);
    }
    reserved.push(mount.target);
    targets.set(mount.service, reserved);
  }
}

export async function prepareCertificateOverride(projectId: number, resolved: unknown): Promise<string | null> {
  const bindings = listProjectCertificates(projectId).filter((binding) => !binding.removing);
  if (!bindings.length) return null;
  validateCertificateMounts(resolved, bindings.flatMap(certificateConsumers));
  const services = plainRecord<{ volumes: object[] }>();
  for (const binding of bindings) {
    for (const consumer of certificateConsumers(binding)) {
      const source = certificateMountSource(binding, consumer);
      const local = certificateMountSource(binding, consumer, false);
      try {
        await access(path.join(local, "current", "fullchain.pem"));
        await access(path.join(local, "current", "privkey.pem"));
      } catch {
        throw new Error(`Waiting for the managed certificate for ${binding.hostname} before mounting it into ${consumer.service}.`);
      }
      const entry = services[consumer.service] ??= { volumes: [] };
      entry.volumes.push({ type: "bind", source, target: consumer.target, read_only: true, bind: { create_host_path: false } });
    }
  }
  const file = path.resolve(config.deployRoot, ".stackport", String(projectId), "certificates.override.yml");
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, dumpYamlDoc({ services }), { mode: 0o600 });
  return file;
}
