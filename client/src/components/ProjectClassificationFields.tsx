import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Plus, X } from "lucide-react";
import type { Instance } from "../api/types";
import {
  classificationLabelError, MAX_CLASSIFICATION_TAGS, splitTags, type ClassificationDraft,
} from "../lib/projectClassification";
import { normalizeOrganizationLabel } from "../lib/projectOrganization";
import { ProjectGroupField } from "./ProjectGroupField";
import { Button } from "./ui/button";
import { Field } from "./ui/field";
import { Input } from "./ui/input";

export function LabelCombobox({ label, value, options, onChange, disabled }: {
  label: string; value: string; options: string[]; onChange: (value: string) => void; disabled?: boolean;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const error = classificationLabelError(value);
  useEffect(() => { input.current?.setCustomValidity(error ?? ""); }, [error]);

  const needle = normalizeOrganizationLabel(value);
  const choices = options.filter((option) => normalizeOrganizationLabel(option).includes(needle))
    .slice(0, 7).map((option) => ({ value: option, label: option }));
  if (needle && !error && !options.some((option) => normalizeOrganizationLabel(option) === needle)) {
    choices.push({ value: value.trim(), label: "Create value “" + value.trim() + "”" });
  }
  const expanded = open && choices.length > 0 && !disabled;
  const index = Math.min(active, choices.length - 1);
  useEffect(() => {
    if (expanded) document.getElementById(id + "-choice-" + index)?.scrollIntoView({ block: "nearest" });
  }, [expanded, id, index]);

  function choose(next: string) {
    onChange(next);
    setOpen(false);
    input.current?.focus();
  }

  return <Field label={label} htmlFor={id} optional error={error}>
    <div className="relative min-w-0" onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}>
      <Input id={id} ref={input} value={value} disabled={disabled} autoComplete="off"
        role="combobox" aria-autocomplete="list" aria-expanded={expanded} aria-controls={id + "-choices"}
        aria-activedescendant={expanded ? id + "-choice-" + index : undefined}
        aria-invalid={!!error} aria-describedby={error ? id + "-help" : undefined}
        onFocus={() => setOpen(true)}
        onChange={(event) => { onChange(event.target.value); setOpen(true); setActive(0); }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape" && expanded) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
          } else if (choices.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            setOpen(true);
            setActive(expanded ? Math.max(0, Math.min(index + (event.key === "ArrowDown" ? 1 : -1), choices.length - 1)) : 0);
          } else if (event.key === "Enter" && expanded) {
            event.preventDefault();
            choose(choices[index].value);
          }
        }} />
      {expanded && <ul id={id + "-choices"} role="listbox" aria-label={label + " suggestions"}
        className="absolute inset-x-0 top-full z-20 mt-1 max-h-52 overflow-auto rounded-md border border-border bg-popover p-1 shadow-lg">
        {choices.map((choice, optionIndex) => (
          <li key={choice.value} id={id + "-choice-" + optionIndex} role="option" aria-selected={optionIndex === index}
            className="cursor-pointer rounded px-2 py-2 text-sm wrap-anywhere aria-selected:bg-accent"
            onPointerDown={(event) => event.preventDefault()} onClick={() => choose(choice.value)}>
            {choice.label}
          </li>
        ))}
      </ul>}
    </div>
  </Field>;
}

export function TagEditor({ value, onChange, options, disabled, label = "Tags", limit = MAX_CLASSIFICATION_TAGS }: {
  value: string; onChange: (value: string) => void; options: string[]; disabled?: boolean; label?: string; limit?: number | null;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState("");
  const [pasteError, setPasteError] = useState<string>();
  const tags = splitTags(value);
  const keySet = new Set(tags.map(normalizeOrganizationLabel));
  const suggestions = options.filter((tag) => !keySet.has(normalizeOrganizationLabel(tag))
    && normalizeOrganizationLabel(tag).includes(normalizeOrganizationLabel(pending))).slice(0, 5);

  function nextTags(raw: string) {
    const added = new Map<string, string>();
    for (const tag of splitTags(raw)) {
      const key = normalizeOrganizationLabel(tag);
      if (!keySet.has(key) && !added.has(key)) added.set(key, tag);
    }
    return [...tags, ...added.values()];
  }

  function problem(next: string[]): string | undefined {
    if (limit !== null && next.length > limit) return `Use at most ${limit} tags.`;
    return next.map(classificationLabelError).find(Boolean);
  }

  function add(raw: string) {
    const next = nextTags(raw);
    const error = problem(next);
    setPasteError(error);
    if (error) { setPending(raw.replace(/[\r\n]+/g, ", ")); return; }
    onChange(next.join(", "));
    setPending("");
  }

  function remove(index: number) {
    setPasteError(undefined);
    onChange(tags.filter((_, i) => i !== index).join(", "));
    input.current?.focus();
  }

  const error = pasteError ?? problem(nextTags(pending));
  useEffect(() => { input.current?.setCustomValidity(error ?? ""); }, [error]);

  return <Field label={label} htmlFor={id} optional error={error} hint={limit === null ? undefined : `${tags.length} of ${limit} tags`}>
    <div className="grid min-w-0 gap-2" onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget) && pending.trim() && !error) add(pending);
    }}>
      {tags.length > 0 && <ul className="flex min-w-0 flex-wrap gap-1.5">
        {tags.map((tag, index) => (
          <li key={tag + index} className="flex min-w-0 items-center gap-1 rounded-md border border-border pl-2 text-xs">
            <span className="wrap-anywhere">{tag}</span>
            <Button type="button" size="icon-xs" variant="ghost" className="touch-icon" disabled={disabled} aria-label={"Remove tag " + tag} onClick={() => remove(index)}><X size={12} /></Button>
          </li>
        ))}
      </ul>}
      <div className="flex min-w-0 flex-wrap gap-2">
        <Input id={id} ref={input} value={pending} className="min-w-0 flex-1" placeholder="Add a tag" disabled={disabled}
          aria-describedby={limit !== null || error ? id + "-help" : undefined} aria-invalid={!!error}
          onChange={(event) => { setPending(event.target.value); setPasteError(undefined); }}
          onPaste={(event) => {
            const pasted = event.clipboardData.getData("text");
            if (!/[,\r\n]/.test(pasted)) return;
            event.preventDefault();
            const { selectionStart, selectionEnd } = event.currentTarget;
            const next = pending.slice(0, selectionStart ?? 0) + pasted + pending.slice(selectionEnd ?? pending.length);
            add(next);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter" || event.key === ",") {
              event.preventDefault();
              if (pending.trim()) add(pending);
            } else if (event.key === "Backspace" && !pending && tags.length) {
              event.preventDefault();
              remove(tags.length - 1);
            } else if (event.key === "Escape" && (pending || error)) {
              event.preventDefault();
              event.stopPropagation();
              setPending("");
              setPasteError(undefined);
            }
          }} />
        <Button type="button" variant="outline" disabled={disabled || !pending.trim() || !!error}
          onPointerDown={(event) => event.preventDefault()} onClick={() => add(pending)}><Plus size={13} />Add tag</Button>
      </div>
      {suggestions.length > 0 && <div className="form-actions">
        {suggestions.map((tag) => <Button key={tag} type="button" variant="ghost" size="sm"
            className="min-w-0 whitespace-normal wrap-anywhere" disabled={disabled || (limit !== null && tags.length >= limit)}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => add(tag)}><Plus size={12} />{tag}</Button>)}
      </div>}
    </div>
  </Field>;
}

export function ProjectClassificationFields({ lead, value, onChange, projects, disabled, hideEnvironment }: {
  /** A field to put first. */
  lead?: ReactNode;
  /** The environment belongs to an instance, so project-level forms leave it out. */
  hideEnvironment?: boolean;
  value: ClassificationDraft;
  onChange: (value: ClassificationDraft) => void;
  projects: readonly Pick<Instance, "classification">[];
  disabled?: boolean;
}) {
  function options(labels: string[]) {
    return [...new Map(labels.sort((a, b) => a.localeCompare(b)).map((label) => [normalizeOrganizationLabel(label), label])).values()];
  }
  const purposes = options(projects.flatMap((project) => project.classification?.purpose ?? []));
  const environments = options(projects.flatMap((project) => project.classification?.environment ?? []));
  const tags = options(projects.flatMap((project) => project.classification?.tags ?? []));
  return <div className="grid min-w-0 gap-4 sm:grid-cols-2">
    {lead}
    <LabelCombobox label="Purpose" options={purposes} value={value.purpose} disabled={disabled} onChange={(purpose) => onChange({ ...value, purpose })} />
    {!hideEnvironment && <LabelCombobox label="Environment" options={environments} value={value.environment} disabled={disabled} onChange={(environment) => onChange({ ...value, environment })} />}
    <div className="min-w-0 sm:col-span-2">
      <TagEditor options={tags} value={value.tags} disabled={disabled} onChange={(tags) => onChange({ ...value, tags })} />
    </div>
  </div>;
}

export function ProjectOrganizationFields({ group, onGroupChange, classification, onClassificationChange, projects, disabled, hideEnvironment }: {
  hideEnvironment?: boolean;
  group: string;
  onGroupChange: (group: string) => void;
  classification: ClassificationDraft;
  onClassificationChange: (value: ClassificationDraft) => void;
  projects: readonly Pick<Instance, "classification" | "groupName">[];
  disabled?: boolean;
}) {
  return <ProjectClassificationFields lead={<ProjectGroupField value={group} onValueChange={onGroupChange} projects={projects} disabled={disabled} />}
    value={classification} onChange={onClassificationChange} projects={projects} disabled={disabled} hideEnvironment={hideEnvironment} />;
}
