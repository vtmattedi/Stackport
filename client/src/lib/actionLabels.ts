/** Human names for action kinds, shared by the project page's result line and the running-actions list. */
export const ACTION_LABEL: Record<string, string> = {
  deploy: "Deploy",
  pull: "Fetch source",
  compose: "Deploy",
  build: "Build",
  recreate: "Deploy, all containers",
  restart: "Restart",
  "force-rebuild": "Deploy without cache",
  rollback: "Roll back",
  upload: "Upload",
  stop: "Stop",
  "stop-purge": "Stop and delete data",
  "redeploy-service": "Rebuild one container",
  "drop-volumes": "Delete a container's data",
  network: "Network change",
  "ssl-issue": "Certificate request",
  "nginx-apply": "Proxy update",
  "nginx-app": "Stackport address update",
  "docker-prune": "Docker clean-up",
  "certbot-issue": "Certificate request",
  "certbot-renew": "Certificate renewal",
  "certbot-delete": "Certificate removal",
};

export function actionLabel(kind: string): string {
  return ACTION_LABEL[kind] ?? (kind || "Action");
}

const CANCELABLE_PROJECT_ACTIONS = new Set(["build", "deploy", "pull", "compose", "recreate", "restart", "force-rebuild", "redeploy-service"]);

export function isCancelableProjectAction(kind: string): boolean {
  return CANCELABLE_PROJECT_ACTIONS.has(kind);
}

/** Runs that a project's Deployments tab lists. The others leave their output only with the run itself. */
export function isListedDeployment(kind: string): boolean {
  return ["deploy", "rollback", "recreate", "force-rebuild", "compose", "upload"].includes(kind);
}
