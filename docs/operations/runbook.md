# Operator runbook

What to look at, in order, when something is wrong on a Stackport host. Written after the
[1.3.0 routing outage](../incidents/1.3.0-network-outage.md), where diagnosis lost time to a log command
that looked in the wrong place.

Run the host commands as root (`sudo`). Container names are fixed: `stackport` (the app) and
`stackport-nginx`.

## Where the logs are

| What | Where | Notes |
|---|---|---|
| Warnings and errors | `docker logs stackport` | Since 1.3.7 the app repeats warnings and errors on the console, so this is the first place to look. Lines are JSON; the `msg` field says what happened. |
| Everything the app logs | `/var/lib/stackport/logs/app.log` on the host (`/app/logs/app.log` in the container) | Info level and above (`LOG_LEVEL`). A line that is only here is routine. |
| Who did what | `/var/lib/stackport/logs/audit.log` | Also shown in the app under Activity. |
| nginx | `docker logs stackport-nginx` and `/var/lib/stackport/nginx/` | `failed.conf` is the last generated config nginx refused. |
| One deploy | The project's Deployments tab | Build and `compose` output for that action. |

```bash
docker logs --tail 200 stackport
docker logs --since 1h stackport 2>&1 | grep -E '"level":(40|50)'    # warnings (40) and errors (50)
```

## Administrator passkeys

Sign in with your administrator password and open **Settings → Account and security → Passkeys**. Select **Add a passkey**, enter a name and your current password, then follow the browser prompt to use your device or a FIDO2 security key that supports discoverable credentials and user verification. You can enroll multiple passkeys. **Sign in with a passkey** appears at the configured origin once a passkey has been registered.

Stackport defaults to the saved HTTPS dashboard address managed by its Nginx integration. The origin includes the scheme, hostname and any non-default port. The relying party ID (RP ID) defaults to the hostname alone.

For a custom HTTPS reverse proxy, put the public browser origin in `/etc/stackport/stackport.env`. Use an origin with no trailing slash or path. Set `STACKPORT_PASSKEY_RP_ID` only if you need a stable parent domain and control its use. The RP ID must be the origin hostname or a registrable parent of it.

```dotenv
STACKPORT_PASSKEY_ORIGIN=https://admin.example.com:8443
STACKPORT_PASSKEY_RP_ID=admin.example.com
```

Run `sudo stackport repair` to regenerate the application environment, then `sudo docker restart stackport` to load it. TLS must reach Stackport directly or be reported by a trusted reverse proxy using `X-Forwarded-Proto: https`. For local development you can explicitly set `STACKPORT_PASSKEY_ORIGIN=http://localhost:5173` with RP ID `localhost`.

Before changing the dashboard hostname, confirm that you can still sign in with your password. If the RP ID changes, enroll new passkeys at the new address and revoke the old ones in Settings. If the new hostname still matches your explicitly configured RP ID, set the new exact origin and existing passkeys for that RP ID can continue to work.

Revoke a lost passkey in Settings to prevent future sign-ins. Revoking a passkey leaves sessions already issued to it active until they expire or are ended. Changing the administrator password ends existing sessions and keeps registered passkeys. Completing `sudo stackport admin-recovery` as described in [administrator recovery](../../Stackport.md#32-locked-out--stackport-admin-recovery) ends existing sessions and revokes every passkey. Portable backup archives omit passkeys, so sign in with the administrator password after a restore and enroll them again.

## A project's site is down or returns 502

Three commands, in this order. Each one narrows it down.

**1. Is Stackport itself healthy, and is there room for more networks?**

```bash
sudo stackport status
```

Look at `health`, the `containers` list and the `networks:` line. If it says Docker has room for only a few
more networks, that is the cause of anything that fails to *create* a network (a deploy, a start-up). Enlarge
Docker's address pool as the warning explains.

**2. Can Nginx see the service?** Ask from inside Nginx, which is exactly what failed in 1.3.0. For a normal routed project the upstream alias is `sp<projectId>-<service>`, for example `sp7-web`. For a project with **Network isolation** enabled the upstream alias is instead `iso<projectId>-<service>` (for example `iso7-web`). Use the alias actually shown in the generated Nginx configuration or the project's Domains → Routing view, and its configured container port.

```bash
docker exec stackport-nginx nslookup sp7-web 127.0.0.11
docker exec stackport-nginx sh -c 'nc -w 3 sp7-web 80 </dev/null; echo exit=$?'
```

- `nslookup` fails: Nginx cannot resolve the selected alias from any network it shares with the service. Go to step 3.
- `nslookup` works and `exit=1` comes back at once: nothing is listening on that port. Check the service's own
  logs and the container port on the domain.
- `exit=1` after about 3 seconds: something answers the name but drops the connection.
- `exit=0`: nginx can reach it, so look at the application and at `nginx -t`.

The same check is in the app under the project's **HTTP hostnames**. Select **Check routes** to see reachability from Nginx. An MCP token can call
`stackport_get_project_ingress_health`.

**3. Which ingress network should contain the service?**

```bash
docker network inspect stackport-proxy --format '{{range .Containers}}{{.Name}}  {{end}}'
docker inspect <container> --format '{{json .NetworkSettings.Networks}}'
```

For **non-isolated** projects, Nginx and each routed service must share `stackport-proxy`, and the service container needs the `sp<id>-<service>` alias. For an **isolated** project, inspect `stackport-iso-<id>` instead; Nginx and the service must share it under `iso<id>-<service>`:

```bash
docker network inspect stackport-iso-7 --format '{{range .Containers}}{{.Name}}  {{end}}'
docker inspect <container> --format '{{json .NetworkSettings.Networks}}'
```

Missing attachments may be repaired by the next Stackport startup or a redeploy; check `docker logs stackport` for reconciliation errors. Do not manually detach working routes or change Nginx first. See [Network isolation](network-isolation.md).

## NGINX security updates

Stackport's public reverse proxy is the `stackport-nginx` container. After a release
that changes its pinned image, `sudo stackport update` should recreate the proxy
without changing managed application containers. Verify the **running binary** rather
than relying on the version in the source tree:

```bash
sudo stackport update
docker exec stackport-nginx nginx -v
docker exec stackport-nginx nginx -t
docker inspect stackport-nginx --format '{{.Config.Image}}'
```

The November 2026 NGINX2Root disclosures (including CVE-2026-123007 and
CVE-2026-123633) require NGINX 1.30.7+ (stable) or 1.31.9+ (mainline).
Stackport enables HTTP/2, so an older upstream nginx build is exposed to
HTTP/2 vulnerabilities when reachable from the internet. If an update cannot
replace the old container, inspect `docker logs stackport-nginx` and the
Compose output; do not assume that updating the application image patches nginx.
A rollback performed with the fixed CLI retains the running nginx container, even
when the older Stackport revision pins a vulnerable image. After any rollback,
verify `nginx -v` again: reinstalling or explicitly recreating nginx from an old
Compose file can still downgrade it.

## Do not hide errors

Do not add `2>/dev/null` or `|| true` while diagnosing. During the 1.3.0 outage part of the diagnosis time
went on a workaround whose errors were hidden by `2>/dev/null` (see the postmortem). Read the whole message:
the reason a command fails is usually in the output you would be throwing away.

## Other checks

From 1.4.10, server startup checks Stackport's saved hostname when publishing and HTTPS are enabled. If its certificate is missing, startup applies the HTTP challenge route, requests the certificate using the saved Certbot settings, then reapplies nginx for HTTPS. DNS must reach this host and a Certbot email must be configured. A failure is logged and retried on the next startup. Existing certificates, explicit HTTP settings and disabled publishing are preserved; the installer's `STACKPORT_DOMAIN` does not replace a saved hostname.

When you add or rename a routed hostname, Stackport requests a certificate and redirects HTTP to HTTPS once it is ready. Set **Allow non-secure HTTP** to serve the hostname over plain HTTP instead. A new HTTPS route serves the HTTP-01 challenge and returns 503 for other HTTP requests until it has a certificate. Point every name on the route at this server, including both the bare domain and `www` if they share a route. If issuance fails, check DNS and the Certbot email, then use **Issue cert** on the domain. If a hostname rename fails before the new route is ready, Stackport keeps the old route so you can retry. Stackport also obtains a certificate before switching its own address.

A project owns its purpose, tags, group, repository and security policy. Each project has one permanent primary instance, and you can add more with **Projects → project → New instance**. Every instance builds and runs independently with its own checkout, Compose stack, domains, environment, triggers and health settings, so branches, duplicates of a branch and uploads all use the same model. An instance's name defaults to its branch. Creating an instance queues its first deploy immediately, and a failed first deploy leaves an instance you can still open and fix. A generated hostname under the default base domain is optional. Point wildcard DNS for that base domain at Stackport, or create a DNS record for each generated hostname. Stackport uses the primary route if the instance exposes the same service and port, or its sole available target. Choose the route in **Domains** when several targets remain.

Choose **Independent** to enter instance-specific values under **Environment**, or **Share primary** (secondary instances only) to read the primary instance's managed values live on each deploy; shared files are read-only on the secondary. Instances start with manual deployment enabled. Their checkouts and Docker data use separate names, so Compose files must omit fixed container names and use instance-specific tags for built images. Deleting a secondary instance permanently removes its containers, data and checkout. Deleting a project deletes all of its instances. A full backup carries the project and all its instances.

Upgrading to the instance model (release 1.12) rewrites the database schema. Stackport first writes a verified snapshot beside the database (`<database>.before-migration-046.bak`, mode 600) and refuses to start the upgrade if any project cannot be converted safely, listing the problems without secrets. Existing runtime IDs, folders, Compose names, containers, volumes, domains and history are preserved without a redeploy, and old branch deployments become secondary instances of their parent. The change is not additive, so releases before it cannot read the migrated database: roll back by restoring the snapshot before any new write. API clients and MCP tools change with it: runtime routes move from `/api/projects/:id/...` to `/api/instances/:id/...`, and runtime MCP tools take `instanceId`.

For GitHub App projects, choose **Post the preview URL on the pull request** to publish the HTTPS link to a matching open PR after deployment. Grant the App **Pull requests: Read and write** if the installation does not already have it. GitHub permission failures appear in the action log.

`npm run test:ingress:docker` exercises this startup path with real nginx, a saved hostname and a locally issued test certificate, then checks that a later startup reuses it. Readiness, challenge serving, certificate detection, config generation, validation and reload use production code; the external CA is substituted. It needs local `stackport:ci`, `nginx:1.30.7-alpine` and `certbot/certbot` images, uses disposable Docker resources and publishes no host ports.

```bash
docker exec stackport-nginx nginx -t      # is the generated config valid?
docker network ls | wc -l                 # network count; available address pools depend on Docker configuration
sudo stackport repair                     # reconcile network, nginx scaffold, secrets ownership
sudo stackport rollback                   # previous Stackport version; NOT a full ingress/network/data restore
```

`sudo stackport update` prints the network headroom before it starts. A warning there is a reason to enlarge
the pool first:

```bash
sudo stackport network-pool                                      # where things stand
sudo stackport network-pool set --base 10.20.0.0/14 --size 24    # room for 1024 networks
```

`set` checks the range against this host's routes and interfaces (it refuses one that clashes with a VPN or a private
network), backs up `/etc/docker/daemon.json`, lists the containers that will not restart by themselves, and asks before
restarting Docker, which stops every container until it starts again (unless `live-restore` is on). If Docker does not come back it puts the old
file back. Networks that exist keep their ranges. `--no-restart` writes the file and leaves the restart to you. Server > Network in the UI shows
the same numbers and which networks use them, and can remove the ones nothing is attached to.

To reboot the machine: `sudo stackport reboot [--in <minutes>]`, or Server → Updates and power. On older installations upgraded from before 1.3.9, `sudo stackport repair` reconciles the host power units. **A Stackport image rollback does not replay all Docker network, generated Nginx or workload state.** Operator-controlled update infrastructure restore points are a separate, [planned 1.5 feature](../roadmap/1.5.md).

## Backup and restore (levels 1 and 2)

`sudo stackport backup [--level 1|2] [--out FILE]` writes one passphrase-encrypted archive (scrypt + AES-256-GCM; the
passphrase is the only key and Stackport cannot recover it). It is separate from the automatic database copy `update` makes
(`/var/lib/stackport/backups/update-*`), which only protects an update.

| Level | Contains | Does **not** contain |
| --- | --- | --- |
| 1 | Instance settings, administrator identity (**password hash**, never the password), credentials, integrations, global domains, webhook scripts, and the keys that decrypt the stored secrets | Projects of any kind |
| 2 (default) | Level 1 plus every project's record, source and deployment configuration, Compose snapshots, managed `.env` files **with their secret values**, domains/routes, health checks and files uploaded for manually uploaded projects | Workload data |

Neither level contains application data: databases, volumes, uploaded user files and broker state are **not** recovered by
a restore, and Git checkouts, certificates, generated nginx config, sessions and history are not included either (the
archive's manifest lists every exclusion and `stackport backup-verify FILE` prints it). Workload data is covered by the
[full backup](../engineering/full-backup.md) or a level-3 project archive. Treat archives as secrets because they hold
the key material for stored credentials.

```bash
sudo stackport backup --level 2 --out ~/stackport-l2.spbackup
sudo stackport backup-verify ~/stackport-l2.spbackup            # authenticates, checks checksums, schema and that every secret decrypts
sudo stackport restore ~/stackport-l2.spbackup --mode recover   # or --mode clone
```

`restore` **replaces** the installation's configuration (it does not merge). It verifies the archive first, asks you to
type `RESTORE`, stops Stackport (applications keep running), restores in a one-off container, adopts the archive's keys into
`/etc/stackport/secrets.env`, and starts Stackport again. It works with the web UI down. The previous database,
replaced directories and `secrets.env` are kept under `/var/lib/stackport/data/backups/pre-restore-*` and
`/var/lib/stackport/backups/pre-restore-*`; if the restore fails, nothing is changed and Stackport is started again.

- **recover** keeps the instance id, name, administrator password hash and credentials: use it to replace a lost or moved host. Sessions are ended.
- **clone** gives the copy a **new instance id** (the display name may match), ends sessions, removes API tokens and the GitHub App registration, turns GitHub polling, email, web push and webhook scripts off, and pauses every project with its GitHub hooks and automatic-deploy settings cleared. Re-enable each deliberately; two live copies must not process the same webhooks, MQTT writes or OAuth callbacks.
- Host-specific values (domain, certificates) are shown, never applied. On a different machine check `nginx_app_domain` and re-issue certificates.
- An archive made by a newer Stackport is refused (update first); an older one is migrated on restore.

## Hostinger domains and traffic

Save the API token as a **Hostinger** credential in **Settings → Credentials and providers**, then select it under Hostinger on the same page and enable the integration. With Hostinger enabled, **Domains** shows **Check availability**. Add the base domains you want Stackport to manage, then enable Hostinger DNS on each zone where Stackport may read or change records. A DNS change replaces or deletes one complete set of values for a name and type. Review the preview before applying it. Use **Verify** to check Hostinger access and get the TXT value when proof is required.

In **Settings → API, MCP and live status**, grant DNS read and DNS write independently when creating an instance-wide API token. DNS write tokens submit change requests. A signed-in administrator reviews the current and proposed values at the top of **Domains → Domains and DNS** and applies or rejects the change there. Requests expire after five minutes. After a write, Stackport reads the provider's record set to verify the result. If the outcome is uncertain, review the current records before submitting another change.

To monitor a VPS, select your token, click **Fetch VPS list**, and choose a VPS from the list. Stackport estimates usage by summing incoming and outgoing sample bytes for the UTC calendar month and comparing them with the VPS bandwidth allowance. Hostinger's billing totals may differ. Configured notifications fire once per VPS and month at 50%, 75%, and 90%. When coverage is incomplete, **Server → Health** shows the collection error and keeps the last complete estimate from the current month. Quota checks resume when samples cover the month to date.

## Scheduled backups and Backblaze B2

In **Server → Backups**, set a passphrase under **Safe keeping**, then set up **Everything**, **Settings only**, or both under **What runs by itself**. **Schedule one project** backs up a single project on its own schedule. Choose a daily or weekly UTC start time. Scheduled full backups keep containers running, verify staged volume copies, and flag online volume copies for review before a restored project starts. A database may require its own backup for an application-consistent recovery. The start window controls when new project copies may begin. A copy already in progress can finish after the window closes. Scheduled copies check available space against the 1 GiB reserve. Keep each `.spkey` with a record of the archives it protects. Replacing the passphrase only affects subsequent archives.

You can generate a passphrase and save it as a `.spkey` file. This file contains the passphrase in plain text. Keep it in a password manager or another secure location separate from the archive and available after losing the host. Keep older passphrases for archives created before a change. Stackport encrypts the automatic passphrase and stores Backblaze keys in Credentials. Portable restores start with both schedules disabled and without the B2 credentials.

Set local retention for each schedule. Stackport keeps that many completed archives per scope and temporarily retains older copies with pending uploads. It stores the files under `data/backups/scheduled/`. An interrupted upload retries from the sealed local copy. Repeated or permanent failures appear under **Archives** and use the existing browser notification preference.

### Add an offsite copy

Create a private Backblaze B2 bucket. Issue an application key scoped to that bucket and, optionally, to the prefix you enter in Stackport. Give it permission to list, read, and write files. Stackport does not delete remote copies. Use a prefix-scoped [B2 lifecycle rule](https://www.backblaze.com/docs/en/cloud-storage-lifecycle-rules) for remote expiration and cleanup of unfinished uploads.

In **Server → Backups**, select **Connect** beside **Copy outside this server**. Create or select a key, enter the bucket and optional prefix, and enter the region or paste its standard Backblaze S3 endpoint. Use **Test** before or after saving. With automatic uploads enabled, the test checks listing and opens and cancels an empty multipart upload. With uploads disabled, it checks listing only. After saving, use **In Backblaze** under **Archives** to browse and download archives from that destination. Run a backup once and check that its archive says **Here and in Backblaze** before relying on the destination. Retain a separate read key or access to the B2 account to retrieve files after losing Stackport.

Disconnecting B2 or changing its connection settings cancels the active transfer and keeps the local archive. To retry that archive, use working credentials for its original bucket and prefix.

### Recover after losing the host

1. On a fresh Stackport, connect Backblaze with credentials that list and read the original bucket and prefix. Automatic uploads can stay off during recovery. In **Server → Backups → Restore**, choose **Backblaze B2** and list the available backups. A saved `.spbackup` file can also be restored from the same screen. Object paths are `<prefix>/<instance-id>/<scope>/<archive-name>`.
2. If you download through the S3 API, compare the file's SHA-256 to its `sha256` object metadata. Use the archive passphrase to verify and open the archive.
3. Install Stackport at least as new as the release that wrote the archive. Enter the passphrase or load its `.spkey`, inspect the archive, and confirm the replacement. After a full restore, sign in again to bring the projects and their data back. A configuration restore completes after the host restarts.
4. Check the restored routes and application data. Enable schedules and add a B2 key on the recovered host once it owns future backups.
