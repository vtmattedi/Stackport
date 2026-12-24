import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { legacyTarget } from "../client/src/lib/legacyRoutes";

test("pages that moved resolve to where they live now", () => {
  const moved: [string, string][] = [
    ["/home", "/overview"],
    ["/logs", "/activity"],
    ["/logs?actor=admin&range=7d", "/activity?q=admin"],
    ["/settings/encryption", "/settings/account?view=encryption"],
    ["/fleet", "/settings/servers"],
    ["/host", "/server/health"],
    ["/host/docker", "/server/containers"],
    ["/host/docker?view=storage", "/server/storage"],
    ["/host/nginx", "/domains/hostnames"],
    ["/host/nginx?view=config", "/domains/proxy"],
    ["/host/certbot?q=a.example.com", "/domains/hostnames?q=a.example.com"],
    ["/host/hardware?view=vps-traffic", "/server/health?view=vps-traffic"],
    ["/host/power", "/server/updates#power"],
    ["/insights/requests?host=a.example.com&rule=injection", "/traffic/requests?host=a.example.com&rule=injection"],
    ["/insights/resources", "/server/health#usage"],
    ["/settings/domains", "/domains/hostnames"],
    ["/settings/domains?domainTab=dns", "/domains/base"],
    ["/settings/domains?domainTab=hostinger", "/settings/credentials#hostinger"],
    ["/settings/github?installed=1", "/settings/git?installed=1"],
    ["/settings/deploy-triggers?project=4", "/settings/git?project=4&view=triggers"],
    ["/settings/mcp?view=access&client=codex", "/settings/api?view=access&client=codex"],
    ["/settings/live-status", "/settings/api?view=live"],
    ["/settings/backup?backupTab=restore", "/server/backups?backupTab=restore"],
    ["/system/docker", "/server/containers"],
    ["/system?tab=nginx", "/domains/hostnames"],
    ["/system?tab=github", "/settings/git?view=triggers"],
    ["/system?tab=firewall", "/server/health"],
    ["/host/unknown", "/server/health"],
    ["/infrastructure/anything", "/server/health"],
  ];
  for (const [from, to] of moved) {
    const url = new URL(from, "https://stackport.invalid");
    assert.equal(legacyTarget(url.pathname, url.search, url.hash), to, from);
  }
});

test("current pages and unknown paths are left alone", () => {
  for (const path of ["/overview", "/projects/4", "/server/health", "/settings/git", "/settings/unknown", "/nope", "/hosting"]) {
    assert.equal(legacyTarget(path), null, path);
  }
});

test("a moved page never points at another moved page", () => {
  const source = readFileSync(path.join(__dirname, "../client/src/lib/legacyRoutes.ts"), "utf8");
  for (const [, from] of source.matchAll(/^ {2}"(\/[^"]+)":/gm)) {
    const target = legacyTarget(from!);
    assert.ok(target, from);
    assert.equal(legacyTarget(new URL(target, "https://stackport.invalid").pathname), null, `${from} → ${target}`);
  }
});
