import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(__dirname, "..");
const script = path.join(root, "scripts", "set-release-version.cjs");
const files = ["package.json", "package-lock.json", "build-info.json", "client/package.json",
  "client/package-lock.json", "client/build-info.json", "client/public/version.json"];

test("the version writer synchronizes both packages, lockfiles, and version metadata", () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "sp-version-"));
  try {
    for (const file of files) {
      const target = path.join(fixture, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(root, file), target);
    }
    execFileSync(process.execPath, [script, "2.0.1", fixture], { stdio: "pipe" });
    for (const file of files) {
      const json = JSON.parse(fs.readFileSync(path.join(fixture, file), "utf8"));
      assert.equal(json.version, "2.0.1", file);
      if (file.endsWith("package-lock.json")) assert.equal(json.packages[""].version, "2.0.1");
    }
    assert.throws(() => execFileSync(process.execPath, [script, "2.0.2-rc.1", fixture], { stdio: "pipe" }));
  } finally { fs.rmSync(fixture, { recursive: true, force: true }); }
});

test("regular build scripts do not bump the version", () => {
  for (const directory of [".", "client"]) {
    const { scripts } = JSON.parse(fs.readFileSync(path.join(root, directory, "package.json"), "utf8"));
    assert.doesNotMatch(Object.entries(scripts).filter(([key]) => key.startsWith("build")).map(([, value]) => value).join("\n"),
      /version:bump|set-release-version/);
  }
});
