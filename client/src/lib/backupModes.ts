import type { ProjectBackupCopyMode } from "../api/types";

/** How a running project is copied into a backup. */
export const BACKUP_COPY_MODES: { value: ProjectBackupCopyMode; label: string; hint: string }[] = [
  { value: "snapshot", label: "Snapshot (default)", hint: "Copies while it runs, then pauses the containers for a moment so everything is saved as it was at one instant. Nothing restarts." },
  { value: "dump", label: "Dump, then snapshot", hint: "Runs a command such as pg_dump first and saves its output too. The cleanest copy of a database." },
  { value: "live", label: "Online, accept changes", hint: "Never pauses it. Files written during the copy may come from different moments." },
  { value: "verified", label: "Online, verified", hint: "Never pauses it, and fails if its data changes during the copy." },
  { value: "stop", label: "Stop during the copy", hint: "Stops the containers while they are copied, then starts them. The project is offline for that time." },
];

export const COMPOSE_SERVICE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
