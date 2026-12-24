import { useId, useState } from "react";
import { Dialog } from "radix-ui";
import { Filter, X } from "lucide-react";
import { useCloseWatcher } from "../hooks/useCloseWatcher";
import { AppSelect } from "./AppSelect";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { CheckRow, Field } from "./ui/field";
import { Hint } from "./ui/text";
import {
  ANY_FACET, MISSING_FACET, MISSING_ORGANIZATION_LABEL, ORGANIZATION_DIMENSIONS,
  type Facet, type OrganizationDimension, type OrganizationFacets, type OrganizationFilters, type OrganizationOption,
} from "../lib/projectOrganization";

const DIMENSION_LABEL: Record<OrganizationDimension, string> = { group: "Group", purpose: "Purpose", environment: "Environment" };

function activeFacets(filters: OrganizationFilters, facets: OrganizationFacets) {
  const active = ORGANIZATION_DIMENSIONS.flatMap((dimension) => {
    const facet = filters[dimension];
    if (facet.kind === "any") return [];
    const name = facet.kind === "missing" ? MISSING_ORGANIZATION_LABEL[dimension]
      : facets[dimension].find((item) => item.value === facet.value)?.label ?? facet.value;
    return [{
      key: dimension,
      label: facet.kind === "missing" ? name : `${DIMENSION_LABEL[dimension]} · ${name}`,
      next: { ...filters, [dimension]: ANY_FACET },
    }];
  });
  if (filters.tags.kind === "missing") return [...active, { key: "tags", label: "No tags", next: { ...filters, tags: ANY_FACET } }];
  if (filters.tags.kind !== "all") return active;
  const { values } = filters.tags;
  return [...active, ...values.map((value) => {
    const name = facets.tags.find((tag) => tag.value === value)?.label ?? value;
    const remaining = values.filter((tag) => tag !== value);
    const next: OrganizationFilters = { ...filters, tags: remaining.length ? { kind: "all", values: remaining } : ANY_FACET };
    return { key: `tag:${value}`, label: `Tag · ${name}`, next };
  })];
}

function completeOptions(options: OrganizationOption[], active: readonly string[]) {
  return [...options, ...active.filter((value) => !options.some((item) => item.value === value)).map((value) => ({ value, label: value }))];
}

function FacetField({ dimension, current, options, onChange }: {
  dimension: OrganizationDimension;
  current: Facet;
  options: OrganizationOption[];
  onChange: (next: Facet) => void;
}) {
  const id = useId();
  const values = completeOptions(options, current.kind === "value" ? [current.value] : []);
  const choices: { facet: Facet; label: string }[] = [
    { facet: ANY_FACET, label: `Any ${dimension}` },
    { facet: MISSING_FACET, label: MISSING_ORGANIZATION_LABEL[dimension] },
    ...values.map(({ value, label }) => ({ facet: { kind: "value" as const, value }, label })),
  ];
  return <Field htmlFor={id} label={DIMENSION_LABEL[dimension]}>
    <AppSelect id={id} value={JSON.stringify(current)}
      options={choices.map(({ facet, label }) => ({ value: JSON.stringify(facet), label }))}
      onValueChange={(value) => { const choice = choices.find(({ facet }) => JSON.stringify(facet) === value); if (choice) onChange(choice.facet); }} />
  </Field>;
}

export function OrganizationFilterButton({ filters, facets, onChange }: {
  filters: OrganizationFilters;
  facets: OrganizationFacets;
  onChange: (filters: OrganizationFilters) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(filters);
  const selectedTags = draft.tags.kind === "all" ? draft.tags.values : [];
  const tags = completeOptions(facets.tags, selectedTags);
  const count = activeFacets(filters, facets).length;

  function changeOpen(next: boolean) {
    if (next) setDraft(filters);
    setOpen(next);
  }

  useCloseWatcher(open, () => changeOpen(false));

  return <Dialog.Root open={open} onOpenChange={changeOpen}>
    <Dialog.Trigger asChild><Button type="button" variant="outline"><Filter size={14} />Filters{count > 0 ? ` (${count})` : ""}</Button></Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="modal-backdrop">
        <Dialog.Content className="modal-panel" aria-describedby={undefined}>
          <Dialog.Title className="mb-4 font-semibold">Project filters</Dialog.Title>
          <form className="grid min-w-0 gap-4" onSubmit={(event) => { event.preventDefault(); onChange({ ...draft, query: filters.query }); setOpen(false); }}>
            {ORGANIZATION_DIMENSIONS.map((dimension) =>
              <FacetField key={dimension} dimension={dimension} current={draft[dimension]} options={facets[dimension]}
                onChange={(next) => setDraft((value) => ({ ...value, [dimension]: next }))} />)}
            <fieldset className="grid min-w-0 gap-2 rounded-md border border-border p-3">
              <legend className="px-1 text-xs font-medium">Tags</legend>
              <Hint>Match all selected tags.</Hint>
              <div className="max-h-40 overflow-y-auto">
                {tags.map(({ value, label }) => (
                  <CheckRow key={value} title={<span className="wrap-anywhere">{label}</span>}
                    control={<Checkbox checked={selectedTags.includes(value)} onCheckedChange={(on) => {
                      const values = on === true ? [...selectedTags, value] : selectedTags.filter((tag) => tag !== value);
                      setDraft((current) => ({ ...current, tags: values.length ? { kind: "all", values } : ANY_FACET }));
                    }} />} />
                ))}
              </div>
              <CheckRow title="No tags" control={<Checkbox checked={draft.tags.kind === "missing"} onCheckedChange={(on) =>
                setDraft((current) => ({ ...current, tags: on === true ? MISSING_FACET : ANY_FACET }))} />} />
            </fieldset>
            <div className="form-actions justify-end">
              <Dialog.Close asChild><Button type="button" variant="outline">Cancel</Button></Dialog.Close>
              <Button type="submit">Apply filters</Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Overlay>
    </Dialog.Portal>
  </Dialog.Root>;
}

export function OrganizationFilterChips({ filters, facets, onChange, onClear, scopeLabel }: {
  filters: OrganizationFilters;
  facets: OrganizationFacets;
  onChange: (filters: OrganizationFilters) => void;
  onClear: () => void;
  scopeLabel?: string;
}) {
  const active = activeFacets(filters, facets);
  if (active.length === 0 && !filters.query.trim() && !scopeLabel) return null;
  return <div className="form-actions" aria-label="Active project filters" role="group">
    {scopeLabel && <span className="text-xs text-[var(--dim)]">{scopeLabel}</span>}
    {active.map(({ key, label, next }) => (
      <Button key={key} type="button" size="sm" variant="secondary" className="h-auto min-w-0 whitespace-normal py-1.5 text-left wrap-anywhere"
        aria-label={`Remove filter ${label}`} onClick={() => onChange(next)}>{label}<X size={12} /></Button>
    ))}
    <Button type="button" size="sm" variant="ghost" onClick={onClear}>Clear filters</Button>
  </div>;
}
