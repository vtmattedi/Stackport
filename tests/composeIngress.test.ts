import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadYamlDoc } from "../src/modules/deployments/compose/yaml";
import { extractComposeEnvFileRefs, extractRawComposeIngressTargets } from "../src/modules/deployments/compose/ingress";
import { applyStackportProxyNetwork } from "../src/modules/deployments/compose/networking";

const COMPOSE = `
services:
  web:
    env_file: ./front/.env
    ports:
      - "8080:3000"
      - "127.0.0.1:9229:9229/tcp"
      - "\${HOST_PORT:-5000}:\${APP_PORT}"
  api:
    env_file:
      - .env
      - path: api/.env.local
        required: false
    expose: ["4000"]
  worker:
    env_file: [.env]
    environment:
      - PORT=7000
`;

test("raw compose ports become ingress targets without resolving env", () => {
  assert.deepEqual(extractRawComposeIngressTargets(loadYamlDoc(COMPOSE)), [
    { service: "api", containerPort: 4000 },
    { service: "web", containerPort: 3000 },
    { service: "web", containerPort: 9229 },
    { service: "worker", containerPort: 7000 },
  ]);
});

test("env_file references are collected per path with their services", () => {
  assert.deepEqual(extractComposeEnvFileRefs(loadYamlDoc(COMPOSE)), [
    { path: ".env", required: true, services: ["api", "worker"] },
    { path: "api/.env.local", required: false, services: ["api"] },
    { path: "front/.env", required: true, services: ["web"] },
  ]);
});

test("a compose file without services yields nothing", () => {
  assert.deepEqual(extractComposeEnvFileRefs(loadYamlDoc("version: '3'")), []);
  assert.deepEqual(extractRawComposeIngressTargets(null), []);
});

test("an ingress switch clears the old network from services that lost their last route", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "stackport-ingress-switch-"));
  const file = path.join(dir, "compose.yml");
  try {
    await writeFile(file, `
services:
  web:
    image: nginx
    networks:
      - stackport-proxy
  old:
    image: nginx
    networks:
      private: {}
      stackport-proxy:
        aliases: [sp1-old]
networks:
  private: {}
  stackport-proxy:
    name: stackport-proxy
    external: true
`);
    assert.equal((await applyStackportProxyNetwork(dir, "compose.yml", ["web"], 1, true)).ok, true);
    const doc = loadYamlDoc(await readFile(file, "utf8")) as Record<string, Record<string, unknown>>;
    assert.deepEqual(doc.services?.old, { image: "nginx", networks: { private: {} } });
    assert.deepEqual(doc.services?.web, { image: "nginx", networks: { default: {}, "stackport-iso-1": { aliases: ["iso1-web"] } } });
    assert.equal(Object.hasOwn(doc.networks ?? {}, "stackport-proxy"), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
