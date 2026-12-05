# Project classification

Each project has an optional purpose, an optional environment, and zero or more custom tags. Purpose and environment each accept one user-defined label. For example, Client X and Client Y can both use the purpose `client`, while Monitoring and Networking use `infra`. Either purpose can run in `production`. Custom tags cover additional dimensions such as `on-call` or `migration`.

Single values make purpose and environment useful for filters and summaries. Free-form labels let the installation choose its own vocabulary. Tags handle overlapping concerns without requiring a category hierarchy. The settings and the project importer expose the same fields. Project, group, purpose, environment, and tag filters can be combined on the inventory. Home uses the same classification metadata for local filtering and keeps its group cards organized by group.

Existing projects start with empty classification fields. Branch deployments inherit the parent project's classification, including subsequent edits. Portable project archives carry the fields explicitly. Instance backup and restore carries them with the project settings. Peer imports use the same archive path.

Group membership still governs group-scoped access. Classification is display metadata and has no effect on authorization, network placement, deployment policy, or observed state.
