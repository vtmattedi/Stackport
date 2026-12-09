import type { ProjectClassification } from "../api/types";
import type { GroupBy } from "../lib/projectOrganization";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Button } from "./ui/button";

function MetaLabel({ dimension, value, hidden }: { dimension: string; value: string; hidden?: boolean }) {
  return <span className={hidden ? "sr-only" : "min-w-0 rounded border border-border px-1.5 text-xs text-[var(--dim)] wrap-anywhere"} title={dimension}>
    <span className="sr-only">{dimension} </span>{value}
  </span>;
}

export function ProjectOrganizationMeta({ group, classification, groupBy = "none" }: {
  group?: string | null;
  classification?: ProjectClassification | null;
  groupBy?: GroupBy;
}) {
  const tags = classification?.tags ?? [];
  if (!group && !classification?.purpose && !classification?.environment && tags.length === 0) return null;
  const overflow = tags.slice(2);
  return <span className="flex min-w-0 flex-wrap items-center gap-1.5" aria-label="Organization" role="group">
    {group && <MetaLabel dimension="Group" value={group} hidden={groupBy === "group"} />}
    {classification?.purpose && <MetaLabel dimension="Purpose" value={classification.purpose} hidden={groupBy === "purpose"} />}
    {classification?.environment && <MetaLabel dimension="Environment" value={classification.environment} hidden={groupBy === "environment"} />}
    {tags.slice(0, 2).map((tag) => <MetaLabel key={tag} dimension="Tag" value={tag} />)}
    {overflow.length > 0 && <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="xs" className="touch-icon" aria-label={`Show ${overflow.length} more ${overflow.length === 1 ? "tag" : "tags"}`}>+{overflow.length}</Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto max-w-[min(18rem,calc(100vw-24px))] p-2">
        <ul className="grid gap-1 text-xs">{overflow.map((tag) => <li className="wrap-anywhere" key={tag}>{tag}</li>)}</ul>
      </PopoverContent>
    </Popover>}
  </span>;
}
