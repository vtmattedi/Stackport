import { INSTANCE_NAMES_SQL } from "../projects/types";
import type Database from "better-sqlite3";
import { z } from "zod";

/**
 * How a backup copies a project whose containers are running. A project that is not running is always copied as it is. Manual, scheduled and per-project
 * backups all follow this setting.
 *
 * - `snapshot`: the default. Copy while the project runs, then pause its containers only for a last, short catch-up copy and resume them, so every volume is
 *   archived as it was at one moment (crash-consistent, like a filesystem snapshot). Nothing is stopped or restarted.
 * - `dump`: run a command in one service first (for example `pg_dump`) and keep its output with the project's data, then take a snapshot.
 * - `live`: copy online and accept changes, never pausing. The archive records what was actually copied, but files may be from different moments.
 * - `verified`: copy online and fail if the data changed during the copy (what older releases did).
 * - `stop`: stop the project's containers for the copy and start them again. Only when the project owner chooses it.
 */
export const COPY_MODES = ["snapshot", "dump", "live", "verified", "stop"] as const;
export const DEFAULT_COPY_MODE = "snapshot";
export type CopyMode = typeof COPY_MODES[number];

export interface ProjectBackupSettings { copyMode: CopyMode; dumpService: string | null; dumpCommand: string | null }
export interface ProjectBackupSettingsView extends ProjectBackupSettings { projectId: number; projectName: string }

/** The directory, inside the project's managed data directory, that holds dump files. A managed directory's own name never starts with a dot. */
export const DUMP_DIRECTORY = ".stackport-dumps";
/** Suggested command for a Postgres service using the official image's variables. It writes the dump to standard output. */
export const POSTGRES_DUMP_COMMAND = 'pg_dump --username="$POSTGRES_USER" --format=custom --no-password "${POSTGRES_DB:-$POSTGRES_USER}"';

export class ProjectBackupSettingsError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const SERVICE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;

export const projectBackupSettingsInput = z.object({
  copyMode: z.enum(COPY_MODES),
  dumpService: z.string().trim().max(63).nullable().optional(),
  dumpCommand: z.string().trim().max(4000).nullable().optional(),
}).strict().superRefine((value, ctx) => {
  if (value.dumpService && !SERVICE_NAME.test(value.dumpService)) ctx.addIssue({ code: "custom", path: ["dumpService"], message: "Enter the Compose service name, such as db." });
  if (value.dumpCommand && /[\0\r\n]/.test(value.dumpCommand)) ctx.addIssue({ code: "custom", path: ["dumpCommand"], message: "Write the dump command on one line." });
  if (value.copyMode === "dump") {
    if (!value.dumpService) ctx.addIssue({ code: "custom", path: ["dumpService"], message: "Choose the service that runs the dump command." });
    if (!value.dumpCommand) ctx.addIssue({ code: "custom", path: ["dumpCommand"], message: "Enter the command that writes the dump to standard output." });
  }
});

export type ProjectBackupSettingsInput = z.infer<typeof projectBackupSettingsInput>;

interface Row { copy_mode: CopyMode; dump_service: string | null; dump_command: string | null }

export function projectBackupSettings(db: Database.Database, projectId: number): ProjectBackupSettings {
  const row = db.prepare("SELECT copy_mode, dump_service, dump_command FROM project_backup_copy_modes WHERE instance_id = ?").get(projectId) as Row | undefined;
  if (!row || !COPY_MODES.includes(row.copy_mode)) return { copyMode: DEFAULT_COPY_MODE, dumpService: null, dumpCommand: null };
  return { copyMode: row.copy_mode, dumpService: row.dump_service, dumpCommand: row.dump_command };
}

export function listProjectBackupSettings(db: Database.Database): ProjectBackupSettingsView[] {
  const projects = db.prepare(`${INSTANCE_NAMES_SQL} ORDER BY name COLLATE NOCASE, id`).all() as { id: number; name: string }[];
  return projects.map((project) => ({ projectId: project.id, projectName: project.name, ...projectBackupSettings(db, project.id) }));
}

export function parseProjectBackupSettings(body: unknown): ProjectBackupSettingsInput {
  const parsed = projectBackupSettingsInput.safeParse(body);
  if (!parsed.success) throw new ProjectBackupSettingsError(400, parsed.error.issues[0]?.message ?? "Check the backup settings.");
  return parsed.data;
}

export function saveProjectBackupSettings(db: Database.Database, projectId: number, input: ProjectBackupSettingsInput, at: Date = new Date()): ProjectBackupSettingsView {
  const project = db.prepare(`${INSTANCE_NAMES_SQL} WHERE i.id = ?`).get(projectId) as { id: number; name: string } | undefined;
  if (!project) throw new ProjectBackupSettingsError(404, "The instance does not exist.");
  db.prepare(`INSERT INTO project_backup_copy_modes (instance_id, copy_mode, dump_service, dump_command, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(instance_id) DO UPDATE SET copy_mode = excluded.copy_mode, dump_service = excluded.dump_service, dump_command = excluded.dump_command, updated_at = excluded.updated_at`)
    .run(projectId, input.copyMode, input.dumpService || null, input.dumpCommand || null, at.toISOString());
  return { projectId: project.id, projectName: project.name, ...projectBackupSettings(db, projectId) };
}
