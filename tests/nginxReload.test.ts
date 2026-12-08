import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

test("reloading the installed Nginx config validates first and keeps the installed file on a reload failure", async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "stackport-nginx-reload-"));
  const original = process.env["NGINX_PATH"];
  process.env["NGINX_PATH"] = root;
  context.after(async () => {
    if (original === undefined) delete process.env["NGINX_PATH"];
    else process.env["NGINX_PATH"] = original;
    await fs.rm(root, { recursive: true, force: true });
  });
  const { reloadCurrentNginxConfig } = await import("../src/modules/ingress/nginx/configWriter");
  const target = path.join(root, "sites-available", "default");
  const calls: string[][] = [];
  let valid = false;
  let reloads = false;
  context.mock.method(childProcess, "execFile", (cmd: string, args: string[], _options: unknown, done: (error: Error | null, stdout: string, stderr: string) => void) => {
    assert.equal(cmd, "docker");
    const nginxArgs = args.slice(3);
    calls.push(nginxArgs);
    if (nginxArgs[0] === "-t") done(valid ? null : new Error("validation failed"), "", valid ? "syntax is ok" : "invalid config");
    else done(reloads ? null : new Error("reload failed"), "", reloads ? "signal sent" : "reload failed after validation");
  });

  assert.match((await reloadCurrentNginxConfig()).output, /No generated config/);
  assert.deepEqual(calls, []);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, "# installed config\n");

  assert.deepEqual(await reloadCurrentNginxConfig(), { ok: false, validationOk: false, output: "invalid config" });
  assert.deepEqual(calls, [["-t"]]);
  valid = true;
  const failed = await reloadCurrentNginxConfig();
  assert.equal(failed.ok, false);
  assert.equal(failed.validationOk, true);
  assert.match(failed.output, /syntax is ok\nreload failed after validation/);
  assert.deepEqual(calls.slice(1), [["-t"], ["-s", "reload"]]);
  assert.equal(await fs.readFile(target, "utf8"), "# installed config\n");

  reloads = true;
  assert.deepEqual(await reloadCurrentNginxConfig(), { ok: true, validationOk: true, output: "syntax is ok\nsignal sent" });
});
