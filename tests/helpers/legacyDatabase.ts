import Database from "better-sqlite3";
import { applyBaselineSchema } from "../../src/config/database";
import { MIGRATIONS, runMigrations } from "../../src/migrations";

/** The last migration of the flat-projects schema. Everything after it belongs to the instance model. */
export const LAST_FLAT_MIGRATION = 45;

/** A database exactly as the last release before project instances left it: the baseline schema and every migration up to 45. */
export function createLegacyDatabase(file: string = ":memory:"): Database.Database {
  const db = new Database(file);
  db.pragma("foreign_keys = ON");
  applyBaselineSchema(db);
  runMigrations(db, MIGRATIONS.filter(({ id }) => id <= LAST_FLAT_MIGRATION));
  return db;
}

export function legacySnapshot(): Buffer {
  const db = createLegacyDatabase();
  try { return db.serialize(); } finally { db.close(); }
}
