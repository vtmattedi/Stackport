import type { ComposeStack, ContainerInfo, Instance } from "../api/types";

export type StackState = "running" | "partial" | "stopped";

/** What runs together: a project, another Compose stack, or a container on its own. */
export interface ContainerGroup {
  key: string;
  kind: "project" | "stack" | "single";
  name: string;
  instanceId: number | null;
  stack: ComposeStack | null;
  containers: ContainerInfo[];
  state: StackState;
  /** Percent of one core, all containers together; null when none was measured. */
  cpu: number | null;
  memory: string | null;
}

export function stackState(containers: readonly Pick<ContainerInfo, "state">[]): StackState {
  const running = containers.filter(({ state }) => state === "running").length;
  return running === 0 ? "stopped" : running === containers.length ? "running" : "partial";
}

const UNITS: Record<string, number> = { b: 1, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4, kb: 1e3, mb: 1e6, gb: 1e9 };

/** Docker prints "12.5MiB / 3.8GiB"; this is the first figure in bytes. */
export function memoryBytes(text: string): number | null {
  const match = /^([\d.]+)\s*([a-z]+)/i.exec(text.trim());
  const unit = match && UNITS[match[2]!.toLowerCase()];
  return match && unit ? Number(match[1]) * unit : null;
}

function sum(values: (number | null)[]): number | null {
  const known = values.filter((value): value is number => value !== null && Number.isFinite(value));
  return known.length ? known.reduce((total, value) => total + value, 0) : null;
}

const readable = (bytes: number) => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GiB` : `${Math.round(bytes / 1024 ** 2)} MiB`;

export function containerGroups(stacks: readonly ComposeStack[], standalone: readonly ContainerInfo[], instances: readonly Pick<Instance, "id" | "name">[]): ContainerGroup[] {
  const group = (kind: ContainerGroup["kind"], key: string, name: string, containers: ContainerInfo[], stack: ComposeStack | null, instanceId: number | null): ContainerGroup => {
    const memory = sum(containers.map(({ stats }) => (stats ? memoryBytes(stats.mem) : null)));
    return { key, kind, name, instanceId, stack, containers, state: stackState(containers), cpu: sum(containers.map(({ stats }) => (stats ? Number.parseFloat(stats.cpu) : null))), memory: memory === null ? null : readable(memory) };
  };
  return [
    ...stacks.map((stack) => {
      // Stackport runs a project in a folder named `<id>-<slug>`, and Compose names the stack after it.
      const id = /^(\d+)-/.exec(stack.name)?.[1];
      const instance = id === undefined ? undefined : instances.find((item) => item.id === Number(id));
      return group(instance ? "project" : "stack", `stack:${stack.name}`, instance?.name ?? stack.name, stack.containers, stack, instance?.id ?? null);
    }),
    ...standalone.map((container) => group("single", `container:${container.id}`, container.name, [container], null, null)),
  ].sort((a, b) => a.name.localeCompare(b.name));
}

export function matchesContainer(group: Pick<ContainerGroup, "name" | "stack">, container: Pick<ContainerInfo, "name" | "service" | "image">, search: string): boolean {
  const text = [group.name, group.stack?.name, container.name, container.service, container.image].filter(Boolean).join(" ").toLowerCase();
  return search.toLowerCase().split(/\s+/).filter(Boolean).every((word) => text.includes(word));
}
