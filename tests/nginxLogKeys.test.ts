import { test } from "node:test";
import assert from "node:assert/strict";
import { extractNginxEntries, parseNginxContent, periodKeyOf } from "../src/modules/observability/routes/metrics";

function line(method: string, requestPath: string): string {
  const when = new Date().toUTCString();
  const d = new Date();
  const mon = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][d.getUTCMonth()];
  const stamp = `${String(d.getUTCDate()).padStart(2, "0")}/${mon}/${d.getUTCFullYear()}:${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}:00 +0000`;
  void when;
  return `203.0.113.9 - - [${stamp}] "${method} ${requestPath} HTTP/1.1" 200 10 "-" "curl/8"`;
}

test("request methods and paths taken from the log are counted as data, whatever they are called", () => {
  const log = [line("GET", "/"), line("constructor", "toString"), line("__proto__", "__proto__"), line("GET", "/")].join("\n");
  const result = parseNginxContent(log, false, 24, new Set(), false);
  assert.equal(result.methodCounts["GET"], 2);
  assert.equal(result.methodCounts["constructor"], 1);
  assert.equal(result.methodCounts["__proto__"], 1);
  assert.deepEqual(result.topPaths.map((p) => [p.path, p.count]).sort(), [["/", 2], ["__proto__", 1], ["toString", 1]]);
  assert.equal(typeof result.methodCounts["constructor"], "number");
});

test("only the real periods are accepted, not names every object inherits", () => {
  assert.equal(periodKeyOf("7d"), "7d");
  assert.equal(periodKeyOf("30d"), "30d");
  for (const bad of ["constructor", "__proto__", "toString", "1y", undefined, ["7d"]]) assert.equal(periodKeyOf(bad), "24h");
});

test("console exclusion precedes summary aggregation and the recent sample limit", () => {
  const log = [
    `${line("GET", "/assets/select.js")} "site.example.test" 0.02`,
    `${line("GET", "/api/overview")} "CONSOLE.example.test" 0.01`,
    `${line("GET", "/api/actions/running")} "console.example.test" 0.01`,
  ].join("\n");
  const excluded = "console.example.test";
  const aggregate = parseNginxContent(log, false, 24, new Set(), false, excluded);
  assert.equal(aggregate.totalRequests, 1);
  assert.deepEqual(aggregate.domains.map((row) => row.host), ["site.example.test"]);
  const sample = extractNginxEntries(log, false, 24, new Set(), false, undefined, 1, excluded);
  assert.deepEqual(sample.entries.map((entry) => entry.path), ["/assets/select.js"]);
  assert.equal(sample.truncated, false);
  const consoleOnly = extractNginxEntries(log, false, 24, new Set(), false, excluded, 2);
  assert.equal(consoleOnly.entries.length, 2);
  assert.equal(parseNginxContent(log, false, 24, new Set(), false).totalRequests, 3);
});

test("multi-domain project traffic is aggregated and sampled before the request limit", () => {
  const log = [
    `${line("GET", "/one")} "ONE.example.test" 0.02`,
    `${line("GET", "/two")} "two.example.test" 0.31`,
    `${line("GET", "/unrelated")} "busy.example.test" 0.99`,
  ].join("\n");
  const hosts = new Set(["one.example.test", "two.example.test"]);
  const stats = parseNginxContent(log, false, 24, new Set(), false, undefined, hosts);
  assert.equal(stats.totalRequests, 2);
  assert.equal(stats.bytesTotal, 20);
  assert.equal(stats.p95ResponseMs, 310);
  assert.equal(stats.uniqueIps, 1);
  const sample = extractNginxEntries(log, false, 24, new Set(), false, undefined, 1, undefined, hosts);
  assert.deepEqual(sample.entries.map((entry) => entry.path), ["/two"]);
  assert.equal(sample.truncated, true);
  assert.equal(stats.latestAt, sample.entries[0].time);
});
