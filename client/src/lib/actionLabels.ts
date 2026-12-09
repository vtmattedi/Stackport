/** Human names for action kinds, shared by the project page's result line and the running-actions list. */
export const ACTION_LABEL: Record<string, string> = {
  deploy: "Deploy",
  pull: "Fetch source",
  compose: "Rebuild current source",
  build: "Rebuild",
  recreate: "Rebuild and recreate containers",
  "force-rebuild": "Rebuild without cache",
  rollback: "Roll back",
  upload: "Upload",
  stop: "Stop",
  "stop-purge": "Stop and delete data",
  "redeploy-service": "Service redeploy",
  "drop-volumes": "Drop volumes",
  network: "Network change",
  "ssl-issue": "SSL issuance",
  "nginx-apply": "Nginx apply",
  "nginx-app": "Stackport domain update",
  "docker-prune": "Docker cache prune",
  "certbot-issue": "Certificate issue",
  "certbot-renew": "Certificate renewal",
  "certbot-delete": "Certificate removal",
};

export function actionLabel(kind: string): string {
  return ACTION_LABEL[kind] ?? (kind || "Action");
}

const CANCELABLE_PROJECT_ACTIONS = new Set(["build", "deploy", "pull", "compose", "recreate", "force-rebuild", "redeploy-service"]);

export function isCancelableProjectAction(kind: string): boolean {
  return CANCELABLE_PROJECT_ACTIONS.has(kind);
}
