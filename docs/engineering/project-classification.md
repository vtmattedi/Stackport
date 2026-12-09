# Project classification

Each project has an optional purpose, an optional environment, and zero or more custom tags. Purpose and environment each accept one user-defined label. For example, Client X and Client Y can both use the purpose `client`, while Monitoring and Networking use `infra`. Either purpose can run in `production`. Custom tags cover additional dimensions such as `on-call` or `migration`.

Projects groups the visible inventory by Group, Purpose, Environment, or None. Group is the default. Section headers keep status and attention counts visible when collapsed. The filter sheet combines project scope, search, group, purpose, environment, and tags. Selecting multiple tags requires every selected tag on the project. The missing-value choices are separate from saved label values, including a group literally named `Ungrouped`.

Links encode grouping and filters in the query string. Explicit URL values win over local preferences. Grouping and collapsed sections are saved per browser and console origin. Home links carry the selected card's facet to Projects. Project metadata updates arrive through the existing inventory and status channels and retain the age of the runtime sample.

Creation, resumed setup, and project Settings use the optional Organization editor. Purpose and environment support existing suggestions and new values. Tags support paste and individual removal. Matching descriptive labels trims whitespace and ignores case while preserving the saved spelling. Group membership matches the exact name and governs group-scoped access.

Existing and older imported projects can have empty classification. Branch deployments inherit their parent's group and classification, including later edits. Archives preserve descriptive fields, and full instance recovery or clone restores stored group assignments. A foreign project archive or peer move starts the project ungrouped so the destination operator can assign access locally. A project archive restored into its own instance retains its group.

The administrator batch endpoint applies metadata edits to the selected primary projects in one transaction. Omitted fields keep their values. Null clears a single-value field. Tags can be added or removed, and removal takes precedence when a tag appears in both lists. Each request includes the selected projects' current organization values. If a later edit would be overwritten, the batch asks the operator to refresh and review. Retrying an already-applied batch reports those rows as unchanged.

Paired instances with the View grant expose their own project organization. Grouping and filter options use the selected peer's available projects. Each peer keeps independent view preferences. Older peers can omit classification, which appears under the relevant missing-value section. Cached offline inventory shows when it was fetched and marks live status as unconfirmed. Assign group membership on the instance that owns the project.
