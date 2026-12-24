import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardPaste, Copy, Eye, EyeOff, FilePlus, Plus, Search, Trash2, Upload, WandSparkles, X } from "lucide-react";
import { api, ApiError } from "../api/client";
import type { EnvVariable, ProjectEnvFile } from "../api/types";
import { EMPTY_VARIABLE, mergeVariables, normalizeEnvRelativePath, parseEnvText, variableProblem } from "../lib/env";
import { notify } from "../lib/notify";
import { queryKeys } from "../lib/queryKeys";
import { cn } from "../lib/utils";
import { AppSelect } from "./AppSelect";
import { useConfirm } from "./ConfirmDialog";
import { NumberInput } from "./NumberInput";
import { SaveBar } from "./SaveBar";
import { useUnsavedChanges } from "./UnsavedChanges";
import { Button } from "./ui/button";
import { Field } from "./ui/field";
import { Input } from "./ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Textarea } from "./ui/textarea";
import styles from "./EnvEditor.module.scss";

type Draft = { id: number | null; path: string; variables: EnvVariable[] };
const ROOT = ".env";

const draftOf = (file: ProjectEnvFile | undefined, path = ROOT): Draft => ({
  id: file?.id ?? null, path: file?.relativePath ?? path, variables: file?.variables.map((item) => ({ ...item })) ?? [],
});
const same = (a: Draft, b: Draft) => a.path === b.path && JSON.stringify(a.variables.filter((v) => v.key || v.value)) === JSON.stringify(b.variables);

/**
 * A project's variables, edited where they are listed. Values stay hidden until asked for.
 * Nothing reaches a running container until the next deploy or restart.
 */
export function EnvEditor({ projectId, files, onFilesChange, initialPath, onEditedChange }: {
  projectId: number; files: ProjectEnvFile[]; onFilesChange: (files: ProjectEnvFile[]) => void;
  /** Opens on this file, or starts it when it does not exist yet. */
  initialPath?: string;
  /** Told when there is something to lose, for a panel that asks before it closes. */
  onEditedChange?: (edited: boolean) => void;
}) {
  const confirm = useConfirm();
  const queries = useQueryClient();
  const [draft, setDraft] = useState<Draft>(() => draftOf(initialPath === undefined ? files[0] : files.find((file) => file.relativePath === initialPath), initialPath));
  // The saved file these edits started from. The file can change meanwhile, from another tab or over MCP.
  const [base, setBase] = useState<Draft>(draft);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [shown, setShown] = useState<ReadonlySet<number>>(new Set());
  const [paste, setPaste] = useState<{ text: string; from?: string } | null>(null);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const lastKey = useRef<HTMLInputElement>(null);

  const file = files.find((item) => item.id === draft.id);
  const saved = draftOf(file, draft.id === null ? draft.path : undefined);
  const isNew = draft.id === null;
  const changed = isNew ? draft.variables.some((item) => item.key || item.value) : !same(draft, base);
  const newer = file !== undefined && !same(saved, base);
  const problem = variableProblem(draft.variables) ?? (normalizeEnvRelativePath(draft.path) ? null : "The file name has to end in .env and stay inside the project.");
  useUnsavedChanges(changed);
  useEffect(() => onEditedChange?.(changed), [changed, onEditedChange]);
  // Untouched, the editor follows the file; saving would otherwise put the old values back.
  useEffect(() => {
    if (!newer || changed) return;
    setDraft(saved);
    setBase(saved);
    setShown(new Set());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `saved` is made anew each time; `file` says when it changed
  }, [newer, changed, file]);

  // What the Compose file reads that has no value: Compose leaves those empty.
  const used = useQuery({ queryKey: ["project", projectId, "compose-variables"], queryFn: () => api.getProjectComposeVariables(projectId), retry: false });
  const unset = (used.data ?? []).filter((item) => item.definedIn === null && !item.hasDefault);
  const inDraft = new Set(draft.path === ROOT ? draft.variables.map((item) => item.key) : []);
  const missing = unset.filter((item) => !inDraft.has(item.name));

  const needle = search.trim().toLowerCase();
  const rows = draft.variables.map((variable, index) => ({ variable, index })).filter(({ variable }) => !needle || variable.key.toLowerCase().includes(needle));
  const elsewhere = needle ? files.filter((item) => item.id !== draft.id && item.variables.some((variable) => variable.key.toLowerCase().includes(needle))) : [];

  function show(next: Draft, from = next) {
    setDraft(next);
    setBase(from);
    setShown(new Set());
    setPaste(null);
    setError("");
  }

  async function leaveDraft(): Promise<boolean> {
    return !changed || confirm({ title: "Discard the changes to this file?", description: `What you changed in ${draft.path} is not saved.`, confirmLabel: "Discard", destructive: true });
  }

  async function open(next: Draft) {
    if (await leaveDraft()) show(next);
  }

  function edit(index: number, patch: Partial<EnvVariable>) {
    setDraft((current) => ({ ...current, variables: current.variables.map((item, i) => (i === index ? { ...item, ...patch } : item)) }));
  }

  function add() {
    // Rendered at once, so the new row takes the keyboard while the tap still counts as one.
    flushSync(() => {
      setSearch("");
      setDraft((current) => ({ ...current, variables: [...current.variables, { ...EMPTY_VARIABLE }] }));
    });
    lastKey.current?.focus();
  }

  function remove(index: number) {
    setDraft((current) => ({ ...current, variables: current.variables.filter((_, i) => i !== index) }));
    setShown(new Set());
  }

  function toggle(index: number) {
    setShown((current) => { const next = new Set(current); if (!next.delete(index)) next.add(index); return next; });
  }

  async function copy(variable: EnvVariable) {
    try { await navigator.clipboard.writeText(variable.value); notify.success(`${variable.key || "Value"} copied.`); }
    catch (failure) { notify.error(failure, "The browser did not allow copying"); }
  }

  async function read(picked: File | undefined) {
    if (picked) setPaste({ text: await picked.text(), from: picked.name });
  }

  function mergePasted() {
    if (!paste) return;
    const parsed = parseEnvText(paste.text);
    if (parsed.length === 0) { setError("There is no NAME=value line in that text."); return; }
    const merged = mergeVariables(draft.variables, parsed);
    setDraft((current) => ({ ...current, variables: merged.variables }));
    setPaste(null);
    setError("");
    setSearch("");
    notify.success(`${merged.added} added${merged.replaced ? `, ${merged.replaced} replaced` : ""}. Save to keep them.`);
  }

  async function addMissing() {
    const names = missing.map(({ name }) => ({ key: name, value: "" }));
    if (draft.path !== ROOT) {
      if (!(await leaveDraft())) return;
      const root = draftOf(files.find((item) => item.relativePath === ROOT));
      show({ ...root, variables: mergeVariables(root.variables, names).variables }, root);
    } else setDraft((current) => ({ ...current, variables: mergeVariables(current.variables, names).variables }));
    setSearch("");
  }

  function refreshChecks() {
    void queries.invalidateQueries({ queryKey: queryKeys.projectComposePolicy(projectId) });
    void queries.invalidateQueries({ queryKey: ["project", projectId, "compose-variables"] });
  }

  async function save() {
    if (problem) { setError(problem); return; }
    setSaving(true);
    setError("");
    try {
      const payload = { relativePath: draft.path, variables: draft.variables.map((item) => ({ key: item.key.trim(), value: item.value })).filter((item) => item.key) };
      const result = draft.id !== null ? await api.updateProjectEnvFile(projectId, draft.id, payload) : await api.createProjectEnvFile(projectId, payload);
      onFilesChange([...files.filter((item) => item.id !== result.id), result].sort((a, b) => a.relativePath.localeCompare(b.relativePath)));
      show(draftOf(result));
      refreshChecks();
      notify.success("Saved. They take effect with the next deploy or restart.");
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : "The variables could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  async function removeFile() {
    if (!file || !(await confirm({
      title: `Delete ${file.relativePath}?`, description: `Its ${file.variables.length} variables are deleted from Stackport. What is running keeps them until the next deploy.`,
      confirmLabel: "Delete the file", destructive: true,
    }))) return;
    try {
      await api.deleteProjectEnvFile(projectId, file.id);
      const left = files.filter((item) => item.id !== file.id);
      onFilesChange(left);
      show(draftOf(left[0]));
      refreshChecks();
    } catch (failure) {
      notify.error(failure, "The file could not be deleted");
    }
  }

  return (
    <div className={cn(styles.editor, dragging && styles.dragging)}
      onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDragging(true); } }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
      onDrop={(event) => { event.preventDefault(); setDragging(false); void read(event.dataTransfer.files[0]); }}>
      {(files.length > 1 || (files.length > 0 && isNew)) && (
        <div className={styles.files} role="group" aria-label="Files">
          {files.map((item) => <button key={item.id} type="button" aria-pressed={item.id === draft.id} onClick={() => { if (item.id !== draft.id) void open(draftOf(item)); }}>
            <span className="mono">{item.relativePath}</span><small>{item.variables.length}</small></button>)}
          {isNew && <button type="button" aria-pressed>New file</button>}
        </div>
      )}
      {missing.length > 0 && (
        <div className={styles.missing}>
          <p>The Compose file reads {missing.length === 1 ? "a variable that has" : `${missing.length} variables that have`} no value: {missing.map((item, index) => <span key={item.name}>{index > 0 && ", "}<span className="mono">{item.name}</span>{item.required && " (required)"}</span>)}.
            {" "}Compose fills them only from <span className="mono">.env</span> at the top of the project.</p>
          <Button type="button" variant="outline" size="sm" onClick={() => void addMissing()}>Add {missing.length === 1 ? "it" : "them"}</Button>
        </div>
      )}
      <section className={styles.card} aria-label={`Variables in ${draft.path}`}>
        <header className={styles.toolbar}>
          {draft.variables.length > 8 ? <label className={styles.search}><Search size={15} aria-hidden="true" /><Input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Filter by name" aria-label="Filter by name" /></label>
            : <h2 className="mono">{isNew ? "New file" : draft.path}</h2>}
          <span className={styles.tools}>
            <Button type="button" variant="outline" onClick={() => setPaste(paste ? null : { text: "" })} aria-expanded={!!paste}><ClipboardPaste size={14} />Paste .env</Button>
            <Button type="button" variant="outline" size="icon" onClick={() => picker.current?.click()} aria-label="Read a file from this device" title="Read a file from this device"><Upload size={15} /></Button>
            <Button type="button" variant="outline" size="icon" onClick={() => void open({ id: null, path: files.some((item) => item.relativePath === ROOT) ? "" : ROOT, variables: [] })} disabled={isNew} aria-label="Start another file" title="Start another file"><FilePlus size={15} /></Button>
            <Button type="button" onClick={add} disabled={file?.unreadable}><Plus size={14} />Add variable</Button>
          </span>
          <input ref={picker} type="file" hidden accept=".env,text/plain" onChange={(event) => { void read(event.target.files?.[0]); event.target.value = ""; }} />
        </header>

        {newer && changed && <p className={styles.unreadable} role="alert">This file was changed somewhere else after you started. Saving replaces that; Discard shows the newer values.</p>}
        {(isNew || draft.path !== ROOT) && (
          <div className={styles.path}>
            <Field label="File" htmlFor="variables-path" hint="Where it is written inside the project, such as services/api/.env.">
              <Input id="variables-path" className="font-mono" value={draft.path} placeholder="services/api/.env" onChange={(event) => setDraft((current) => ({ ...current, path: event.target.value }))} />
            </Field>
          </div>
        )}

        {paste && (
          <div className={styles.paste}>
            <Field label={paste.from ? `Text from ${paste.from}` : "NAME=value lines"} htmlFor="variables-paste" hint={`They are added to ${draft.path || "the new file"}. A name that is already there gets the new value.`}>
              <Textarea id="variables-paste" className="font-mono" rows={7} value={paste.text} autoFocus placeholder={"API_URL=https://example.com\nSECRET_KEY=…"} onChange={(event) => setPaste({ ...paste, text: event.target.value })} />
            </Field>
            <div className="form-actions">
              <Button type="button" onClick={mergePasted} disabled={!paste.text.trim()}>Add these</Button>
              <Button type="button" variant="ghost" onClick={() => setPaste(null)}>Cancel</Button>
            </div>
          </div>
        )}

        {file?.unreadable ? <p className={styles.unreadable} role="alert">The saved values cannot be read with this server's encryption key, so they cannot be shown or saved over. Bring the key back (<span className="mono">ENCRYPTION_KEY</span>, or the old one as <span className="mono">ENCRYPTION_KEY_PREVIOUS</span>), or delete the file and make it again.</p>
          : draft.variables.length === 0 ? <p className={styles.empty}>{paste ? "Nothing here yet." : "No variables yet. Add one, paste a .env, or drop a file here."}</p>
          : rows.length === 0 ? <p className={styles.empty}>No name matches.{elsewhere.length > 0 && <> There is one in {elsewhere.map((item) => item.relativePath).join(", ")}.</>}</p>
          : <ul className={styles.rows}>
            {rows.map(({ variable, index }) => {
              const name = variable.key || `variable ${index + 1}`;
              const visible = shown.has(index);
              return (
                <li key={index}>
                  <Input ref={index === draft.variables.length - 1 ? lastKey : undefined} className="font-mono" aria-label={`Name of variable ${index + 1}`} placeholder="NAME" value={variable.key}
                    autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(event) => edit(index, { key: event.target.value })}
                    onPaste={(event) => {
                      const parsed = parseEnvText(event.clipboardData.getData("text"));
                      if (parsed.length === 0) return;
                      event.preventDefault();
                      setDraft((current) => ({ ...current, variables: mergeVariables(current.variables.filter((_, i) => i !== index || variable.value), parsed).variables }));
                    }} />
                  <div className={styles.value}>
                    <Input className="font-mono" type={visible ? "text" : "password"} autoComplete="off" aria-label={`Value of ${name}`} placeholder="empty" value={variable.value} onChange={(event) => edit(index, { value: event.target.value })} />
                    <span>
                      <Button type="button" variant="ghost" size="icon-sm" onClick={() => toggle(index)} aria-label={`${visible ? "Hide" : "Show"} ${name}`} title={visible ? "Hide" : "Show"}>{visible ? <EyeOff size={15} /> : <Eye size={15} />}</Button>
                      {variable.value
                        ? <Button type="button" variant="ghost" size="icon-sm" onClick={() => void copy(variable)} aria-label={`Copy ${name}`} title="Copy"><Copy size={15} /></Button>
                        : <RandomValue onGenerate={(value) => edit(index, { value })} />}
                    </span>
                  </div>
                  <Button type="button" variant="ghost" size="icon" onClick={() => remove(index)} aria-label={`Remove ${name}`} title="Remove"><Trash2 size={15} /></Button>
                </li>
              );
            })}
          </ul>}
        {file && <footer className={styles.footer}><span>Written to the project each time it deploys.</span><Button type="button" variant="ghost" size="sm" className="text-destructive" onClick={() => void removeFile()}><X size={14} />Delete this file</Button></footer>}
      </section>
      <SaveBar shown={changed} saving={saving} error={error} disabled={file?.unreadable} saveLabel={isNew ? "Create file" : "Save"} onSave={() => void save()} onDiscard={() => show(isNew ? draftOf(files[0]) : saved)} />
      {error && !changed && <p className={styles.unreadable} role="alert">{error}</p>}
    </div>
  );
}

type KeyFormat = "base64" | "base64url" | "hex";
const FORMATS = [{ value: "base64", label: "base64" }, { value: "base64url", label: "base64url" }, { value: "hex", label: "hex" }];

function randomValue(size: number, format: KeyFormat): string {
  const bytes = crypto.getRandomValues(new Uint8Array(size));
  if (format === "hex") return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  const base64 = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""));
  return format === "base64url" ? base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : base64;
}

function RandomValue({ onGenerate }: { onGenerate: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  const [size, setSize] = useState<number | null>(32);
  const [format, setFormat] = useState<KeyFormat>("base64");
  const valid = size !== null && Number.isInteger(size) && size >= 1 && size <= 65536;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><Button type="button" variant="ghost" size="icon-sm" aria-label="Make a random value" title="Make a random value"><WandSparkles size={15} /></Button></PopoverTrigger>
      <PopoverContent align="end" collisionPadding={12} className={styles.random}>
        <Field label="Bytes" htmlFor="random-size"><NumberInput id="random-size" min={1} max={65536} value={size} onValueChange={setSize} /></Field>
        <Field label="Written as" htmlFor="random-format"><AppSelect id="random-format" value={format} onValueChange={(value) => setFormat(value as KeyFormat)} options={FORMATS} /></Field>
        <Button type="button" disabled={!valid} onClick={() => { if (valid) { onGenerate(randomValue(size, format)); setOpen(false); } }}>Use a random value</Button>
      </PopoverContent>
    </Popover>
  );
}
