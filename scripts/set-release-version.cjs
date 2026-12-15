#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");

const version = process.argv[2];
if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version ?? "")) {
  throw new Error("Supply a stable SemVer version, for example 1.8.0.");
}

const root = path.resolve(process.argv[3] ?? path.join(__dirname, ".."));
for (const relative of ["package.json", "package-lock.json", "build-info.json", "client/package.json",
  "client/package-lock.json", "client/build-info.json", "client/public/version.json"]) {
  const file = path.join(root, relative);
  const saved = JSON.parse(fs.readFileSync(file, "utf8"));
  const value = relative.endsWith("build-info.json") ? { name: saved.name, version } : saved;
  value.version = version;
  if (value.packages?.[""]) value.packages[""].version = version;
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}
