import { useId } from "react";
import type { ProjectClassification } from "../api/types";
import { emptyClassification, type ClassificationDraft } from "../lib/projectClassification";
import { AppSelect } from "./AppSelect";
import { Button } from "./ui/button";
import { Field } from "./ui/field";
import { Input } from "./ui/input";

export function ProjectClassificationFields({ value, onChange, disabled }: {
  value: ClassificationDraft; onChange: (value: ClassificationDraft) => void; disabled?: boolean;
}) {
  const id = useId();
  return <div className="grid gap-3 sm:grid-cols-2">
    <Field label="Purpose" htmlFor={`${id}-purpose`} optional>
      <Input id={`${id}-purpose`} value={value.purpose} maxLength={64} placeholder="e.g. client or infra" disabled={disabled} onChange={(event) => onChange({ ...value, purpose: event.target.value })} />
    </Field>
    <Field label="Environment" htmlFor={`${id}-environment`} optional>
      <Input id={`${id}-environment`} value={value.environment} maxLength={64} placeholder="e.g. production or test" disabled={disabled} onChange={(event) => onChange({ ...value, environment: event.target.value })} />
    </Field>
    <Field label="Tags" htmlFor={`${id}-tags`} optional hint="Separate tags with commas." className="sm:col-span-2">
      <Input id={`${id}-tags`} value={value.tags} disabled={disabled} onChange={(event) => onChange({ ...value, tags: event.target.value })} />
    </Field>
  </div>;
}

export function ProjectClassificationFilters({ projects, value, onChange }: {
  projects: readonly { classification?: ProjectClassification | null }[];
  value: ClassificationDraft;
  onChange: (value: ClassificationDraft) => void;
}) {
  const id = useId();
  const dimensions = [
    { key: "purpose", label: "Purpose", options: projects.flatMap(({ classification }) => classification?.purpose ?? []) },
    { key: "environment", label: "Environment", options: projects.flatMap(({ classification }) => classification?.environment ?? []) },
    { key: "tags", label: "Tag", options: projects.flatMap(({ classification }) => classification?.tags ?? []) },
  ] as const;
  if (dimensions.every(({ options }) => options.length === 0) && !Object.values(value).some(Boolean)) return null;
  return <div className="flex flex-wrap items-end gap-2">
    {dimensions.map(({ key, label, options }) => {
      const labels = new Map(options.map((name) => [name.toLowerCase(), name]));
      if (value[key] && !labels.has(value[key])) labels.set(value[key], value[key]);
      return <Field key={key} label={label} htmlFor={`${id}-${key}`} className="min-w-32 flex-1 sm:flex-none">
        <AppSelect id={`${id}-${key}`} value={value[key]} onValueChange={(next) => onChange({ ...value, [key]: next })}
          options={[{ value: "", label: "Any" }, ...[...labels].sort((a, b) => a[1].localeCompare(b[1])).map(([key, label]) => ({ value: key, label }))]} />
      </Field>;
    })}
    {Object.values(value).some(Boolean) && <Button type="button" variant="ghost" onClick={() => onChange(emptyClassification)}>Clear filters</Button>}
  </div>;
}
