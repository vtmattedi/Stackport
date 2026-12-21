import * as fs from "fs";
import * as path from "path";
import { config } from "../config/env";
import type { Migration } from "./index";

/** The same rule as projects/workspace.ts. Copied here because a migration must keep meaning what it meant when it was written. */
function slugify(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "project";
}

const migration: Migration = {
  id: 44,
  name: "keep each project's Compose name when it is renamed",
  up(db) {
    const columns = db.prepare("PRAGMA table_info(projects)").all() as { name: string }[];
    if (!columns.some((column) => column.name === "compose_slug")) db.exec("ALTER TABLE projects ADD COLUMN compose_slug TEXT");

    // A project's Compose project name and deploy folder are "<id>-<slug>". Until now the slug followed the display name, so a rename moved
    // running stacks out of sight and the next deploy created empty volumes. From here the slug is stored. For a project renamed before this
    // migration, the folder still on disk carries the slug its containers and volumes were created under, so that is the one to keep.
    let folders: string[] = [];
    // The directory is the configured deploy root, not user input.
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    try { folders = fs.readdirSync(path.resolve(config.deployRoot), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name); }
    catch { /* No deploy root yet: every project keeps the slug of its current name. */ }
    const rows = db.prepare("SELECT id, name FROM projects WHERE compose_slug IS NULL").all() as { id: number; name: string }[];
    const set = db.prepare("UPDATE projects SET compose_slug = ? WHERE id = ?");
    for (const { id, name } of rows) {
      const derived = slugify(name);
      const prefix = `${id}-`;
      const found = folders.filter((folder) => folder.startsWith(prefix));
      // Keep the current name's slug when its folder exists or nothing is ambiguous; only a single folder under another slug is a past rename.
      const slug = found.includes(`${prefix}${derived}`) || found.length !== 1 ? derived : found[0].slice(prefix.length);
      set.run(slug || derived, id);
    }
  },
};

export default migration;
