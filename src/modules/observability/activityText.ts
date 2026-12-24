/**
 * What an audited action or a run did, in words: [what it was about, the verb]. Reads after its subject: "shop variables changed",
 * "shop variables could not be changed". An action that is not here is shown by its recorded name, so nothing is ever left out.
 */
const PHRASES = new Map<string, [thing: string, verb: string]>(Object.entries({
  // Runs, by kind.
  deploy: ["", "deployed"], compose: ["", "deployed"], build: ["", "built"], recreate: ["", "deployed, all containers"],
  "force-rebuild": ["", "deployed without cache"], restart: ["", "restarted"], rollback: ["earlier version", "restored"],
  pull: ["source", "fetched"], upload: ["files", "replaced"], stop: ["", "stopped"], "stop-purge": ["", "stopped and its data deleted"],
  "redeploy-service": ["one container", "rebuilt"], "drop-volumes": ["one container's data", "deleted"],
  network: ["network", "changed"], "domain-route": ["hostname route", "changed"], "domain-rename": ["hostname", "renamed"],
  "ssl-issue": ["certificate", "issued"], "certbot-issue": ["certificate", "issued"], "certbot-renew": ["certificate", "renewed"],
  "certbot-delete": ["certificate", "removed"], "nginx-apply": ["proxy configuration", "applied"], "nginx-app": ["Stackport address", "changed"],
  "docker-prune": ["Docker space", "freed"], move: ["", "moved"], backup: ["", "backed up"], "backup-recovery": ["", "restarted after a backup"],
  "instance-remove": ["", "removed"], "domain-add": ["hostname", "added"],

  // Finished by an app over MCP; the others are the runs above.
  "mcp.write.hostname.finished": ["hostname", "changed"], "mcp.write.project-delete.finished": ["", "deleted"],

  // Projects.
  "project.create": ["", "created"], "project.delete": ["", "deleted"], "project.update": ["settings", "changed"],
  "project.pause": ["", "paused"], "project.resume": ["", "resumed"], "project.health-check": ["health", "checked"],
  "project.favorite": ["", "added to favorites"], "project.unfavorite": ["", "removed from favorites"],
  "project.env-create": ["variables file", "added"], "project.env-update": ["variables", "changed"], "project.env-delete": ["variables file", "deleted"],
  "project.domain-add": ["hostname", "added"], "project.domain-remove": ["hostname", "removed"], "project.domain-rename": ["hostname", "renamed"],
  "project.domain-route": ["hostname route", "changed"], "project.domain-ssl": ["HTTPS setting", "changed"], "project.ssl-issue": ["certificate", "issued"],
  "project.certificate-create": ["certificate", "added"], "project.certificate-remove": ["certificate", "removed"],
  "project.certificate-consumers": ["certificate use", "changed"], "project.certificate-suggestion-dismiss": ["certificate suggestion", "dismissed"],
  "project.tcp-exposure-add": ["public port", "opened"], "project.tcp-exposure-update": ["public port", "changed"], "project.tcp-exposure-remove": ["public port", "closed"],
  "project.compose-file": ["Compose file", "changed"], "project.compose-policy-enforcement": ["Compose check", "changed"],
  "project.compose-repair.publish": ["Compose fix", "published"], "project.hardening": ["container protection", "changed"],
  "project.network-group": ["shared network", "changed"], "project.ingress-isolation": ["network isolation", "changed"],
  "project.deploy-trigger": ["deploy trigger", "changed"], "project.github-deploy-on": ["deploy trigger", "changed"], "project.github-auth": ["GitHub access", "changed"],
  "project.webhook.reinstall": ["webhook", "reinstalled"], "project.clear-action-logs": ["deploy logs", "deleted"], "project.action-cancel": ["running action", "canceled"],
  "project.organization.bulk": ["groups and tags", "changed"],
  "instance.create": ["", "created"], "instance.delete": ["", "deleted"], "instance.update": ["settings", "changed"], "instance.first-deploy": ["first deploy", "started"],
  "repo-folder.rename": ["folder", "renamed"], "repo-folder.cleanup": ["unused folder", "deleted"],

  // Account and access.
  login: ["", "signed in"], logout: ["", "signed out"], "setup.login": ["", "signed in to setup"], "setup.create-admin": ["administrator", "created"],
  "setup.recovery": ["administrator access", "recovered"], "admin.change-password": ["password", "changed"],
  "passkey.register": ["passkey", "added"], "passkey.rename": ["passkey", "renamed"], "passkey.revoke": ["passkey", "removed"], "passkey.reauthenticate": ["password", "confirmed"],
  "api-token.create": ["API token", "created"], "api-token.revoke": ["API token", "revoked"],
  "oauth.approve": ["app", "connected"], "oauth.deny": ["app connection", "refused"], "oauth.disconnect": ["app", "disconnected"],
  "credential.create": ["credential", "added"], "credential.delete": ["credential", "deleted"],
  "credential.default": ["default GitHub token", "changed"], "credential.default.clear": ["default GitHub token", "cleared"],

  // The server.
  "domain.add": ["base domain", "added"], "domain.remove": ["base domain", "removed"], "domain.default": ["", "made the default domain"],
  "dns.change": ["DNS record", "changed"], "dns.reject": ["DNS change", "rejected"], "dns.zone.configure": ["DNS management", "changed"],
  "hostinger.configure": ["Hostinger settings", "changed"],
  "docker.network-remove": ["Docker network", "removed"], "system.docker-prune": ["Docker space", "freed"], "system.docker-storage-auto-prune": ["Docker space", "freed automatically"],
  "system.docker-storage-thresholds": ["storage limits", "changed"], "system.hardening-defaults": ["container protection defaults", "changed"],
  "system.nginx-apply": ["proxy configuration", "applied"], "system.nginx-reload": ["proxy", "reloaded"], "system.nginx-app-config": ["Stackport address", "changed"],
  "system.nginx-template-general": ["proxy template", "changed"], "system.nginx-template-project": ["proxy template", "changed"],
  "system.certbot-issue": ["certificate", "issued"], "system.certbot-renew": ["certificate", "renewed"], "system.certbot-delete": ["certificate", "removed"],
  "system.certbot-email": ["certificate email", "changed"], "system.certbot-auto-renew": ["certificates", "checked for renewal"], "system.certbot-auto-renew-reload": ["proxy", "reloaded after renewal"],
  "system.self-update-start": ["update", "started"], "system.self-downgrade-start": ["downgrade", "started"],
  "host.reboot-request": ["reboot", "scheduled"], "host.reboot-cancel": ["reboot", "canceled"],
  "system.shell-open": ["container shell", "opened"], "system.shell-close": ["container shell", "closed"],
  "system.container-logs": ["container logs", "read"], "system.logs-stream-open": ["live logs", "opened"], "system.logs-stream-close": ["live logs", "closed"],
  "status-stream.enable": ["live status", "turned on"], "status-stream.disable": ["live status", "turned off"],
  "status-stream.connect": ["live status", "connected"], "status-stream.disconnect": ["live status", "disconnected"],

  // GitHub.
  "github-app.registered": ["GitHub App", "registered"], "github-app.link": ["GitHub account", "linked"], "github-app.forget": ["GitHub App", "removed"],
  "github-app.sync": ["GitHub accounts", "refreshed"], "github-app.refresh": ["GitHub repositories", "refreshed"], "github-app.rotate": ["GitHub App keys", "replaced"],
  "github-app.import": ["GitHub repositories", "imported"], "github-app.replay": ["GitHub delivery", "replayed"], "github-app.manifest.start": ["GitHub App setup", "started"],

  // Backups.
  "full-backup.download": ["full backup", "downloaded"], "full-restore.upload": ["backup", "uploaded for restore"],
  "scheduled-backup.settings": ["backup schedule", "changed"], "scheduled-backup.run-now": ["backup", "started"], "scheduled-backup.download": ["backup", "downloaded"],
  "scheduled-backup.retry-upload": ["backup upload", "retried"], "scheduled-backup.project-copy-mode": ["backup method", "changed"],
  "project-backup.schedule": ["backup schedule", "changed"], "project-backup.run-now": ["backup", "started"], "project-backup.download": ["backup", "downloaded"],
  "project-backup.restore.started": ["restore of a backup", "started"], "project-backup.restore.finished": ["backup", "restored as a new project"],
  "project-backup.retry-upload": ["backup upload", "retried"],

  // Other servers.
  "instance.rename": ["this server", "renamed"], "peer.pairing-code.issue": ["pairing code", "created"], "peer.register": ["server", "paired"],
  "peer.paired": ["server", "paired"], "peer.re-paired": ["server", "paired again"], "peer.remove": ["paired server", "removed"], "peer.released": ["paired server", "disconnected"],
  "peer.controller.revoke": ["server's access", "revoked"], "peer.controller.forget": ["old pairing", "forgotten"],
  "peer.key-rotate": ["pairing key", "replaced"], "peer.key-rotated": ["pairing key", "replaced"], "peer.secrets-read": ["secret values", "read by a paired server"],
  "peer.request": ["change", "made by a paired server"],
  "move.requested": ["move", "requested"], "move.start": ["move", "started"], "move.started": ["move", "started"], "move.confirm": ["move", "confirmed"],
  "move.abort": ["move", "canceled"], "move.done": ["move", "finished"], "move.committed": ["move", "finished"], "move.rolled-back": ["move", "undone"],
  "transfer.prepared": ["arrival", "prepared"], "transfer.committed": ["", "received from another server"], "transfer.aborted": ["arrival", "canceled"], "transfer.ssl": ["certificate", "issued"],
}));

/** Failures that read badly as "could not be ...". */
const FAILED = new Map(Object.entries({
  deploy: "deploy failed", compose: "deploy failed", recreate: "deploy failed", "force-rebuild": "deploy failed", build: "build failed",
  restart: "restart failed", rollback: "restore failed", "instance.first-deploy": "first deploy failed",
  login: "failed to sign in", "setup.login": "failed to sign in to setup", "passkey.reauthenticate": "gave a wrong password", move: "move failed", backup: "backup failed",
  "move.needs-attention": "move needs your attention", "status-stream.connect": "live status connection refused", "peer.denied": "request from a paired server refused",
  "move.commit-failed": "move could not be finished", "move.commit-refused": "move could not be finished",
}));

const RUNNING = new Map(Object.entries({
  deploy: "is deploying", compose: "is deploying", recreate: "is deploying", "force-rebuild": "is deploying without cache", build: "is building",
  restart: "is restarting", rollback: "is being restored to an earlier version", stop: "is stopping", move: "is moving", backup: "is being backed up",
}));

/** `ok` null: it is still running. */
export function activityText(action: string, ok: boolean | null): string {
  const phrase = PHRASES.get(action);
  if (ok === null) return RUNNING.get(action) ?? (phrase?.[0] ? `${phrase[0]} is being changed` : "is running an action");
  const failed = ok ? undefined : FAILED.get(action);
  if (failed) return failed;
  if (!phrase) return ok ? action : `${action} failed`;
  const [thing, verb] = phrase;
  if (ok) return thing ? `${thing} ${verb}` : verb;
  return `${thing ? `${thing} ` : ""}could not be ${verb}`;
}
