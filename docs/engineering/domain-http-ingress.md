# Domain HTTP ingress (feature branch)

A routed hostname, not a project or legacy internalPort, owns HTTP ingress policy. The instance provides defaults. The application still validates its own requests.

## Authority

- HTTP MCP read: inspect typed policies through get_project_setup, with existing group restrictions.
- HTTP MCP write: bounded typed policy on a domain belonging to a permitted project; preview then confirm, bind to current domain/route/policy, return an action ID. Never accept raw proxy directives, paths, templates, arbitrary upstreams or global reload commands.
- Peers: typed policy via projects:write, never raw proxy editing.
- Authenticated local admin UI/API: typed policy and a separate privileged raw domain editor, requiring an admin session even behind the peer gateway. Raw data is not part of ProjectDomain and does not appear in remote domain views.
- Local stdio MCP is privileged maintenance, not an extension of remote HTTP MCP. Do not add raw editing tools there; existing admin maintenance commands are outside the remote catalog.

## First increment

maxRequestBodyBytes is nullable; null leaves the Nginx default unchanged. Positive integer bytes up to 1 GiB, no zero/unlimited. The ceiling is an initial design decision, not a per-request application limit. Generation and apply are scoped to the domain; applying policy does not issue TLS or change routes. Keep default request buffering. MW 3D needs 130 MiB (136314880 bytes).

## Cutover

Project-level raw proxy runtime, public DTO, update API and UI are removed. The raw domain editor has its own admin-only endpoints. The native root body limit is not accepted as a raw root directive; explicit custom server blocks remain an administrator escape hatch. No legacy inheritance, fallback, or copying raw project content to hostnames. Old physical columns remain solely because migrations are additive-only for binary rollback. Rename preserves the hostname policy; archives carry typed policies, and raw directives are imported only with explicit opt-in and a mapped hostname. The Nginx apply queue serializes domain policy mutation and apply, and restores desired settings on failure. Project action results are generic to avoid exposing shared proxy diagnostics; the local administrator can inspect Nginx diagnostics.

## Before merge

Run typecheck, lint, unit tests, UI build and Docker ingress smoke tests. Exercise actual HTTPS uploads, sibling-domain isolation, failed reload recovery and the backup/transfer paths. Native buffering and bounded timeouts are separate follow-ups. Do not deploy before validation.
