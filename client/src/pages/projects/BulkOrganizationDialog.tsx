import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Dialog } from "radix-ui";
import { ApiError, api } from "../../api/client";
import type { OrganizationBatchInput, OrganizationBatchResult, Project } from "../../api/types";
import { AppSelect } from "../../components/AppSelect";
import { LabelCombobox, TagEditor } from "../../components/ProjectClassificationFields";
import { ProjectGroupField } from "../../components/ProjectGroupField";
import { ProjectOrganizationMeta } from "../../components/ProjectOrganizationMeta";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Hint } from "../../components/ui/text";
import { splitTags } from "../../lib/projectClassification";
import { deriveOrganization, inventoryOrganization } from "../../lib/projectOrganization";

type LabelMode = "keep" | "set" | "clear";
type LabelChange = { mode: LabelMode; value: string };
type GroupMode = "keep" | "move" | "clear";
type Stage = "edit" | "review" | "group" | "result";
const KEEP: LabelChange = { mode: "keep", value: "" };
const LABEL_MODES = [
  { value: "keep", label: "Leave unchanged" },
  { value: "set", label: "Set a value" },
  { value: "clear", label: "Clear value" },
];
const GROUP_MODES = [
  { value: "keep", label: "Leave unchanged" },
  { value: "move", label: "Move to a group" },
  { value: "clear", label: "Ungroup" },
];

function LabelEdit({ label, draft, onChange, values, current }: {
  label: string; draft: LabelChange; onChange: (draft: LabelChange) => void; values: string[]; current: string | null | undefined;
}) {
  const id = useId();
  return <div className="grid min-w-0 gap-2">
    <Field label={label + " change"} htmlFor={id}>
      <AppSelect id={id} value={draft.mode} options={LABEL_MODES} onValueChange={(mode) => onChange({ ...draft, mode: mode as LabelMode })} />
    </Field>
    <Hint>{current === undefined ? "Mixed values" : current === null ? "Currently blank" : `Current value · ${current}`}</Hint>
    {draft.mode === "set" && <LabelCombobox label={label} value={draft.value} options={values} onChange={(value) => onChange({ ...draft, value })} />}
  </div>;
}

/** Selection data is captured when the dialog opens and compared by the server before applying. */
export function BulkOrganizationDialog({ selected, inventory, hiddenCount, onClose, onSaved, onDone, focusAfterClose }: {
  selected: Project[];
  inventory: Project[];
  hiddenCount: number;
  onClose: () => void;
  onSaved: () => void;
  onDone: () => void;
  focusAfterClose: () => void;
}) {
  const [targets, setTargets] = useState(selected);
  const [purpose, setPurpose] = useState(KEEP);
  const [environment, setEnvironment] = useState(KEEP);
  const [groupMode, setGroupMode] = useState<GroupMode>("keep");
  const [group, setGroup] = useState("");
  const [add, setAdd] = useState("");
  const [remove, setRemove] = useState("");
  const [stage, setStage] = useState<Stage>("edit");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; conflict: boolean } | null>(null);
  const [hint, setHint] = useState("");
  const [result, setResult] = useState<OrganizationBatchResult | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, [stage]);
  const groupId = useId();
  const { facets } = useMemo(() => deriveOrganization(inventory.map(inventoryOrganization)), [inventory]);
  const additions = splitTags(add);
  const removals = splitTags(remove);
  const changes: OrganizationBatchInput["changes"] = {
    ...(groupMode === "keep" ? {} : { groupName: groupMode === "clear" ? null : group.trim() }),
    ...(purpose.mode === "keep" ? {} : { purpose: purpose.mode === "clear" ? null : purpose.value.trim() }),
    ...(environment.mode === "keep" ? {} : { environment: environment.mode === "clear" ? null : environment.value.trim() }),
    ...(additions.length || removals.length ? { tags: { add: additions, remove: removals } } : {}),
  };
  const invalid = Object.keys(changes).length === 0 || changes.groupName === "" || changes.purpose === "" || changes.environment === "";
  const summaries = [
    changes.purpose !== undefined && (changes.purpose === null ? "Clear Purpose" : `Set Purpose to “${changes.purpose}”`),
    changes.environment !== undefined && (changes.environment === null ? "Clear Environment" : `Set Environment to “${changes.environment}”`),
    changes.groupName !== undefined && (changes.groupName === null ? "Ungroup projects" : `Move to group “${changes.groupName}”`),
    additions.length > 0 && `Add tags ${additions.join(", ")}`,
    removals.length > 0 && `Remove tags ${removals.join(", ")}`,
  ].filter((value): value is string => !!value);

  function currentLabel(field: "purpose" | "environment") {
    const values = new Set(targets.map((project) => project.classification?.[field] ?? null));
    return values.size === 1 ? values.values().next().value : undefined;
  }

  async function apply() {
    setBusy(true);
    setError(null);
    try {
      const outcome = await api.updateOrganizationBatch({
        targets: targets.map((project) => ({ id: project.id, expected: { groupName: project.groupName, classification: project.classification ?? null } })),
        changes,
      });
      setResult(outcome);
      setStage("result");
      onSaved();
    } catch (failure) {
      setError({ message: failure instanceof Error ? failure.message : "Could not save organization.", conflict: failure instanceof ApiError && failure.status === 409 });
    } finally {
      setBusy(false);
    }
  }

  async function refreshSelection() {
    setBusy(true);
    try {
      const rows = new Map((await api.listProjects()).map((project) => [project.id, project]));
      const current = targets.flatMap(({ id }) => rows.get(id) ?? []);
      if (current.length !== targets.length) {
        setError({ message: "A selected project is unavailable. Close this editor and update the selection.", conflict: false });
        return;
      }
      setTargets(current);
      setError(null);
      setHint("The selected projects were refreshed. Review their current values before applying.");
      setStage("edit");
      onSaved();
    } catch (failure) {
      setError({ message: failure instanceof Error ? failure.message : "Could not refresh the selection.", conflict: true });
    } finally {
      setBusy(false);
    }
  }

  const title = stage === "edit" ? "Edit organization" : stage === "review" ? "Review organization changes"
    : stage === "group" ? "Confirm group change" : "Organization updated";
  return <Dialog.Root open onOpenChange={(open) => { if (!open && !busy) (result ? onDone : onClose)(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="modal-backdrop">
        <Dialog.Content className="modal-panel" aria-describedby={undefined}
          onOpenAutoFocus={(event) => { event.preventDefault(); heading.current?.focus(); }}
          onCloseAutoFocus={(event) => { event.preventDefault(); focusAfterClose(); }}>
          <Dialog.Title ref={heading} tabIndex={-1} className="mb-3 font-semibold">{title}</Dialog.Title>
          {stage !== "result" && <details className="mb-4 rounded-md border border-border p-2.5" open={stage === "review"}>
            <summary className="cursor-pointer text-sm">{targets.length} selected {targets.length === 1 ? "project" : "projects"}{hiddenCount > 0 ? ` · ${hiddenCount} outside the current view` : ""}</summary>
            <ul className="mt-2 grid max-h-44 min-w-0 gap-2 overflow-y-auto">
              {targets.map((project) => <li key={project.id} className="grid gap-1 text-sm wrap-anywhere">
                {project.name}<ProjectOrganizationMeta group={project.groupName} classification={project.classification} />
              </li>)}
            </ul>
          </details>}
          {hint && stage === "edit" && <p className="mb-3 text-sm" role="status">{hint}</p>}
          {stage === "edit" && <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); if (!invalid) { setError(null); setStage("review"); } }}>
            <div className="grid gap-4 sm:grid-cols-2">
              <LabelEdit label="Purpose" draft={purpose} onChange={setPurpose} values={facets.purpose.map(({ label }) => label)} current={currentLabel("purpose")} />
              <LabelEdit label="Environment" draft={environment} onChange={setEnvironment} values={facets.environment.map(({ label }) => label)} current={currentLabel("environment")} />
            </div>
            <TagEditor label="Add tags" value={add} onChange={setAdd} options={facets.tags.map(({ label }) => label)} />
            <TagEditor label="Remove tags" value={remove} onChange={setRemove} options={facets.tags.map(({ label }) => label)} limit={null} />
            <Field label="Group change" htmlFor={groupId}>
              <AppSelect id={groupId} value={groupMode} options={GROUP_MODES} onValueChange={(value) => setGroupMode(value as GroupMode)} />
            </Field>
            {groupMode === "move" && <ProjectGroupField value={group} onValueChange={setGroup} projects={inventory} />}
            <div className="form-actions justify-end">
              <Dialog.Close asChild><Button type="button" variant="outline">Cancel</Button></Dialog.Close>
              <Button type="submit" disabled={invalid}>Review changes</Button>
            </div>
          </form>}
          {stage === "review" && <>
            <ul className="mb-3 grid list-disc gap-1 pl-5 text-sm">
              {summaries.map((summary) => <li className="wrap-anywhere" key={summary}>{summary}</li>)}
            </ul>
            {additions.some((tag) => removals.some((removed) => removed.toLowerCase() === tag.toLowerCase()))
              && <Hint>A tag listed in both fields will be removed.</Hint>}
            <div className="form-actions mt-4 justify-end">
              <Button type="button" variant="outline" disabled={busy} onClick={() => { setError(null); setStage("edit"); }}>Back to edits</Button>
              <Button type="button" disabled={busy} onClick={() => { if (changes.groupName === undefined) void apply(); else setStage("group"); }}>
                {busy ? "Applying…" : changes.groupName === undefined ? "Apply organization" : "Review group access"}
              </Button>
            </div>
          </>}
          {stage === "group" && <>
            <Alert><AlertDescription>
              {changes.groupName === null ? `Remove the group assignment for ${targets.length} selected projects.` : `Assign group “${changes.groupName}” to ${targets.length} selected projects.`}
              {" "}Group-scoped access changes immediately, including for inherited branch deployments.
            </AlertDescription></Alert>
            <div className="form-actions mt-3 justify-end">
              <Button type="button" variant="outline" disabled={busy} onClick={() => { setError(null); setStage("review"); }}>Back to review</Button>
              <Button type="button" disabled={busy} onClick={() => void apply()}>{busy ? "Applying…" : changes.groupName === null ? "Confirm ungroup" : "Confirm group move"}</Button>
            </div>
          </>}
          {error && <div className="mt-3 grid gap-2">
            <Alert variant="destructive"><AlertDescription>{error.message}</AlertDescription></Alert>
            {error.conflict && <div className="form-actions"><Button type="button" variant="outline" disabled={busy} onClick={() => void refreshSelection()}>Refresh selection</Button></div>}
          </div>}
          {result && stage === "result" && <>
            <p role="status" className="text-sm">{result.updated.length} updated · {result.unchanged.length} already matched</p>
            <div className="form-actions mt-4 justify-end"><Dialog.Close asChild><Button type="button">Done</Button></Dialog.Close></div>
          </>}
        </Dialog.Content>
      </Dialog.Overlay>
    </Dialog.Portal>
  </Dialog.Root>;
}
