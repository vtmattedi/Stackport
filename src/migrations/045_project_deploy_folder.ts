import type { Migration } from "./index";

const migration: Migration = {
  id: 45,
  name: "store each project's deploy folder",
  up(db) {
    const columns = db.prepare("PRAGMA table_info(projects)").all() as { name: string }[];
    if (!columns.some((column) => column.name === "deploy_folder")) db.exec("ALTER TABLE projects ADD COLUMN deploy_folder TEXT");
    // Until now the folder was the Compose project name, "<id>-<slug>". Keep exactly that for every project that exists, so no checkout moves.
    db.exec("UPDATE projects SET deploy_folder = id || '-' || compose_slug WHERE deploy_folder IS NULL AND compose_slug IS NOT NULL AND compose_slug <> ''");
  },
};

export default migration;
