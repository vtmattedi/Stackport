# Domain HTTP ingress (feature branch)

A routed hostname, not a project or legacy internalPort, owns HTTP ingress policy. The instance provides defaults. The application still validates its own requests.

## Authority

- HTTP MCP read: inspect typed policies through get_project_setup, with existing group restrictions.
- HTTP MCP write: bounded typed policy on a domain belonging to a permitted project; preview then confirm, bind to current domain/route/policy, return an action ID. Never accept raw proxy directives, paths, templates, arbitrary upstreams or global reload commands.
- Peers: typed policy via projects:write, never raw proxy editing.
- Authenticated local admin UI/API: typed policy and (next phase) a separate privileged raw domain editor. Raw data must not leak into remote domain views.
- Local stdio MCP is privileged maintenance, not an extension of remote HTTP MCP. Do not add raw editing tools there; existing admin maintenance commands are outside the remote catalog.

## First increment

maxRequestBodyBytes is nullable; null leaves the Nginx default unchanged. Positive integer bytes up to 1 GiB, no zero/unlimited. The ceiling is an initial design decision, not a per-request application limit. Generation and apply are scoped to the domain; applying policy does not issue TLS or change routes. Keep default request buffering. MW 3D needs 130 MiB (136314880 bytes).

## Before merge

Remove project-level raw proxy runtime, API, and UI; implement separate local-admin domain raw configuration only if needed, with explicit conflict validation and archive opt-in. No legacy inheritance, fallback, or migration of raw content to all domains. Keep old physical columns solely because Stackport migrations are additive-only for binary rollback. Review backup and transfer paths, permission negative tests, stale confirmation, Nginx failure and sibling-domain isolation. Native buffering and bounded timeouts are separate follow-ups. Do not deploy this intermediate branch before cutover and tests.
