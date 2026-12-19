# Full backup and restore from the dashboard

Settings > Backup. One encrypted file holds an instance's settings and secrets (level 1) and **every project with its data** (level 3); another Stackport restores it, becoming a copy of the first. (For one project moved while the source is stopped, see [peer-control.md](peer-control.md).)

## The file

An `.spbackup` (the same sealed container as every other archive) whose first entry is `full.json` and whose other entries are sealed archives made with the same passphrase: `parts/instance.spbackup` (a level-1 archive, checked exactly as `stackport restore` checks one) and `parts/project-<id>.spbackup` (a level-3 archive each, with its own digest). `full.json` records each part's size and SHA-256, whether the project was running, and how it reached GitHub (credential and App binding by id: the instance part carries both under the same ids).

## Making it (`src/modules/backup/fullBackup.ts`)

A job on the instance being copied. Projects are copied **one at a time** under their project action slots. During a manual backup, Stackport records project state in `full_backups.quiesced_json`, pauses automation, stops the running containers, verifies the archive, and returns the project to its previous state. `reconcileFullBackups` recovers incomplete manual jobs after a restart. The manual archive stays in `data/backups/` for 24 hours.

Scheduled full backups keep services online. Stackport rejects tar warnings about changing files and extracts each staged tar into a temporary directory on the backup filesystem, with free-space checks during extraction. The extracted tree must match the source digests taken before and after capture. Restore checks the imported volume against the recorded digest. Online files can still reflect different moments, so recovery pauses these projects for application review. After local archive verification, the scheduled worker can upload the encrypted archive to B2.

Each project chooses how a scheduled run copies it while it runs (Settings > Backup > Schedules > Project copy modes, stored in `project_backup_settings`; no row means `verified`). A project that is not running is always copied as it is, and manual full backups always stop projects.

- `verified`: the online copy described above. Any change during the copy fails the run.
- `live`: the same staged extraction, but changes are accepted. tar warnings about changing files are tolerated, and each volume records the digest of the staged tree, so the archive still verifies on restore. The manifest sets `onlineChangesAccepted`, and restore warns that a database may need its own recovery.
- `dump`: runs the project's dump command with `sh -c` in the running container of the chosen Compose service (`docker exec`), writes its standard output to `.stackport-dumps/<service>.dump` in the project's managed data directory, then copies like `live`. For Postgres the suggested command is `pg_dump --format=custom`; restore it with `pg_restore`.
- `stop`: stops the project's containers for the copy and starts them again, with the same recovery records as a manual run.

Full backups copy instance and project data and seal the archive in a subprocess. The server records progress, owns project locks, and returns stopped projects to their prior state after cancellation or a restart. Cancel a running manual backup from Settings → Backup. The Docker volume helpers are named and labeled so cancellation can remove the helpers for one operation, and startup removes abandoned helpers for the installation.

Stackport records the IDs of the running containers and restarts those same containers after copying. Their existing images and environment are preserved, and services that were already stopped stay stopped. The project's original pause flag is restored even when a container fails to restart. A failed recovery stops the backup and keeps its recovery record for the monitor to retry under the project's action slot. A new backup and deletion of that record are refused until recovery succeeds.

## Restoring it (`src/modules/backup/fullRestore.ts`)

1. **Upload and inspect.** One streamed request (no resume; a restore that is cut short starts again). Opening the file checks `full.json`, every part against its recorded size and SHA-256, and the instance part with the restore's own verification. Nothing is changed; the preview lists the projects and what will be replaced.
2. **Replace the instance.** The admin types this instance's name and the passphrase. The same `stackport restore` an operator runs is started on the host in a detached container, as the dashboard's update is (`updaterRunArgs`, chroot into the host), because it stops this app, replaces its database and adopts the archive's keys into the host's `secrets.env`. The passphrase reaches it in a file (`STACKPORT_BACKUP_PASSPHRASE_FILE`, mode 600) that the script reads once and removes: it is never an argument or an environment value visible in `docker inspect`. A plan of the projects is written first, in the data directory, outside what the restore replaces.
3. **Bring the projects back.** The restarted instance (now the restored one) shows the pending plan; the admin gives the passphrase again (it is never kept) and each project is imported with the project-archive verification (re-read and recomputed digest, undone on a mismatch), keeps its hostnames, compose service and port, its branch and commit, its credential and App binding where the instance part has them, and is started if it was running (recover) or left paused (clone). A hostname that served TLS gets a certificate request once the projects are back; a failure is told and leaves HTTP. A failed project keeps its part, so it can be tried again.

Verified imports and completed projects are checkpointed in the restore plan. A failed start leaves the imported project paused and its archive available; retry starts that same project without importing its data again. A failed nginx apply is reported as a failed restore and can be retried without redeploying completed projects. A missing archive without an import checkpoint is an error, never evidence of a successful restore.

Full backups carry project-owned, Compose-labeled named volumes, including names with a custom suffix. Attached volumes without a portable name cause the backup to fail. Restore previews flag custom names and storage omissions from older archives. Stackport leaves those projects paused so operators can confirm where Compose will attach the restored data.

## Uploads

Stackport's own nginx route streams `PUT /api/backup/restore/upload` directly to the authenticated API, with request buffering off, a 200 GiB size limit matching the API, and one-hour idle timeouts. Archive inspection also has a one-hour response timeout. These settings also apply to bootstrap HTTPS and do not enlarge managed applications' or other API endpoints' body limits. The sealed upload is kept until completion or cancellation so the preview can be verified again after a page reload. Update the destination before uploading so its generated nginx configuration includes these locations. A proxy outside Stackport can impose a smaller limit and must be configured separately.

## Limits

Certificates, containers and images, deploy history, logs and TCP exposures are not carried (the preview says so). The restore replaces the instance: the previous database and secrets are kept on the host under `backups/pre-restore-…`. The restore needs the host CLI to understand `STACKPORT_BACKUP_PASSPHRASE_FILE`, so the host's `stackport` must be updated before restoring from the dashboard; the dashboard's own update does that.

## Verification

`tests/fullBackup.test.ts` exercises the source pause/start guard, delayed and failed recovery, a real offline database restore into a separate destination, secret decryption, and retry after project start or routing failure. Docker and deployment effects are replaced in that test.

`npm run test:backup:docker` checks the generated configuration through real nginx (a 2 MiB upload, ordinary-route limits, and an over-limit declaration), then exports and imports a real Docker named volume, checking its data, tree digest, ownership and mode. It uses disposable containers, networks and volumes, publishes no host ports, and requires the locally available images `stackport:ci` and `nginx:1.30.7-alpine`. It does not exercise the detached host CLI/chroot, public DNS/TLS issuance, or a full migration between two VPSs; those still need staging verification.

`npm run test:backup:scheduled:docker` creates a scheduled full backup of a running PostgreSQL database, restores it into a fresh Stackport database, then checks a recovered row in PostgreSQL. It uses disposable containers and volumes and needs the local images `stackport:ci` and `postgres:17-alpine`.

`node --import tsx --import ./tests/setup.ts scripts/e2e/backup-helper-cleanup.cjs` checks helper timeouts, rejected reads and writes, interrupted extraction, and restart cleanup against real Docker using a disposable Linux temp directory.
