import type { PeerGrant } from "../../../api/types";

export const GRANT_INFO: Record<PeerGrant, { label: string; hint: string }> = {
  "projects:read": { label: "See projects", hint: "Their status, logs and history." },
  "projects:write": { label: "Manage projects", hint: "Create, set up, deploy, restart and roll back. It can run any container, which is as powerful as root on this server." },
  "projects:env": { label: "Edit variables", hint: "Secret values stay hidden." },
  "projects:secrets": { label: "See secret values", hint: "Passwords and keys in clear text." },
  "projects:shell": { label: "Open a shell", hint: "Inside a project's containers." },
  "projects:destroy": { label: "Delete projects", hint: "Together with their data." },
  "projects:transfer": { label: "Move projects", hint: "To or from this server, with all data and secrets. Removing the original also needs Delete projects." },
  "host:read": { label: "See server load", hint: "Processor, memory, disk, network and alerts. Never control over the server itself." },
};
export const STRONG_GRANTS: readonly PeerGrant[] = ["projects:secrets", "projects:shell", "projects:destroy", "projects:transfer"];

/** Some permissions need others. The server says which, so the form shows what it will really give. */
export const withImplied = (picked: readonly PeerGrant[], implications: Record<PeerGrant, PeerGrant[]>): PeerGrant[] =>
  [...new Set(picked.flatMap((grant) => [grant, ...(implications[grant] ?? [])]))];
export const grantList = (grants: readonly PeerGrant[]) => grants.map((grant) => GRANT_INFO[grant]?.label ?? grant).join(", ");
