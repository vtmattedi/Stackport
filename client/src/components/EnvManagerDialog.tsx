import { useEffect, useMemo, useRef, useState } from "react";
import { useUnsavedChanges } from "./UnsavedChanges";
import { useQueryClient, useQuery } from "@tanstack/react-query";
import { ClipboardPaste, Copy, Eye, EyeOff, FileText, Loader, Plus, Save, Search, Trash2, Upload, WandSparkles, X } from "lucide-react";
import type { EnvVariable, ProjectEnvFile } from "../api/types";
import { api, ApiError } from "../api/client";
import { EMPTY_VARIABLE, normalizeEnvRelativePath, parseEnvText } from "../lib/env";
import { queryKeys } from "../lib/queryKeys";
import { cn } from "../lib/utils";
import { AppSelect, type AppSelectOption } from "./AppSelect";
import { useConfirm } from "./ConfirmDialog";
import { NumberInput } from "./NumberInput";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import styles from "./EnvManagerDialog.module.scss";

type KeyFormat = "base64" | "base64url" | "hex";

interface PendingImport {
  sourceName: string;
  relativePath: string;
  variables: EnvVariable[];
}

interface EnvManagerDialogProps {
  projectId: number;
  projectName: string;
  envFiles: ProjectEnvFile[];
  onEnvFilesChange: (files: ProjectEnvFile[]) => void;
  onClose: () => void;
  /** Opens on this file, or starts a new draft at this path when it doesn't exist yet. */
  initialPath?: string;
}

function editableVariables(envFile: ProjectEnvFile | undefined): EnvVariable[] {
  return envFile?.variables.length ? envFile.variables.map((variable) => ({ ...variable })) : [{ ...EMPTY_VARIABLE }];
}

function generateRandomValue(size: number, format: KeyFormat): string {
  const bytes = crypto.getRandomValues(new Uint8Array(size));
  if (format === "hex") return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  let binary = "";
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  const base64 = btoa(binary);
  return format === "base64url" ? base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : base64;
}

const KEY_FORMAT_OPTIONS: AppSelectOption[] = [
  { value: "base64", label: "base64" },
  { value: "base64url", label: "base64url" },
  { value: "hex", label: "hex" },
];

function RandomValueButton({ onGenerate }: { onGenerate: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  const [size, setSize] = useState<number | null>(32);
  const [format, setFormat] = useState<KeyFormat>("base64");
  const validSize = size != null && Number.isInteger(size) && size >= 1 && size <= 65536;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="icon-xs" title="Generate random value" aria-label="Generate random value">
          <WandSparkles size={13} />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={12} className={styles.generatorPopover}>
        <div className={styles.generatorTitle}>Generate with kg settings</div>
        <div className={styles.generatorGrid}>
          <div className="field">
            <label>Bytes</label>
            <NumberInput min={1} max={65536} value={size} onValueChange={setSize} aria-label="Bytes" />
          </div>
          <div className="field">
            <label>Format</label>
            <AppSelect value={format} onValueChange={(value) => setFormat(value as KeyFormat)} options={KEY_FORMAT_OPTIONS} />
          </div>
        </div>
        <Button
          type="button"
          size="xs"
          disabled={!validSize}
          onClick={() => {
            if (!validSize) return;
            onGenerate(generateRandomValue(size, format));
            setOpen(false);
          }}
        >
          <WandSparkles size={12} /> Generate
        </Button>
      </PopoverContent>
    </Popover>
  );
}

export function EnvManagerDialog({ projectId, projectName, envFiles, onEnvFilesChange, onClose, initialPath }: EnvManagerDialogProps) {
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const firstFile = initialPath === undefined ? envFiles[0] : envFiles.find((file) => file.relativePath === initialPath);
  const [editingEnvId, setEditingEnvId] = useState<number | null>(firstFile?.id ?? null);
  const [draftPath, setDraftPath] = useState(initialPath ?? ".env");
  const [envPath, setEnvPath] = useState(firstFile?.relativePath ?? draftPath);
  const [envVariables, setEnvVariables] = useState<EnvVariable[]>(editableVariables(firstFile));
  const [search, setSearch] = useState("");
  const [visibleValues, setVisibleValues] = useState<Set<number>>(() => new Set());
  const [envError, setEnvError] = useState("");
  const [envMessage, setEnvMessage] = useState("");
  const [lastSaved, setLastSaved] = useState<number | null>(null);
  const [savingEnv, setSavingEnv] = useState(false);
  const [importError, setImportError] = useState("");
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [pasteError, setPasteError] = useState("");
  // Variables the Compose file interpolates that the root .env doesn't define (and that
  // have no default): Compose leaves them empty, or takes Stackport's own value.
  const composeVariables = useQuery({
    queryKey: ["project", projectId, "compose-variables"],
    queryFn: () => api.getProjectComposeVariables(projectId),
    retry: false,
  });
  const unsetVariables = (composeVariables.data ?? []).filter((v) => v.definedIn === null && !v.hasDefault);

  const selectedEnvFile = editingEnvId == null ? undefined : envFiles.find((file) => file.id === editingEnvId);
  const filledEnvVariables = envVariables.filter((variable) => variable.key.trim() || variable.value);
  const envDraftChanged = selectedEnvFile
    ? envPath !== selectedEnvFile.relativePath || JSON.stringify(envVariables) !== JSON.stringify(editableVariables(selectedEnvFile))
    : envPath !== draftPath || filledEnvVariables.length > 0;
  useUnsavedChanges(envDraftChanged);

  const normalizedSearch = search.trim().toLowerCase();
  const searchMatches = useMemo(() => {
    if (!normalizedSearch) return [];
    return envFiles.flatMap((file) => {
      const pathMatches = file.relativePath.toLowerCase().includes(normalizedSearch);
      const variableMatches = file.variables.filter((variable) => (
        variable.key.toLowerCase().includes(normalizedSearch) || variable.value.toLowerCase().includes(normalizedSearch)
      ));
      if (!pathMatches && variableMatches.length === 0) return [];
      return [{ file, pathMatches, variableMatches }];
    });
  }, [envFiles, normalizedSearch]);
  const visibleFiles = normalizedSearch ? searchMatches.map((match) => match.file) : envFiles;
  const variableMatchCount = searchMatches.reduce((total, match) => total + match.variableMatches.length, 0);
  const hiddenFileCount = envFiles.length - visibleFiles.length;
  const visibleVariableEntries = envVariables
    .map((variable, index) => ({ variable, index }))
    .filter(({ variable }) => !normalizedSearch || (
      variable.key.toLowerCase().includes(normalizedSearch) || variable.value.toLowerCase().includes(normalizedSearch)
    ));
  const hiddenVariableCount = envVariables.length - visibleVariableEntries.length;

  function editEnvFile(envFile: ProjectEnvFile) {
    setEditingEnvId(envFile.id);
    setEnvPath(envFile.relativePath);
    setEnvVariables(editableVariables(envFile));
    setVisibleValues(new Set());
    setEnvError("");
    setEnvMessage("");
    setImportError("");
    setPendingImport(null);
    setPasteOpen(false);
    setPasteText("");
    setPasteError("");
  }

  function beginNewEnvFile() {
    setEditingEnvId(null);
    setDraftPath(".env");
    setEnvPath(".env");
    setEnvVariables([{ ...EMPTY_VARIABLE }]);
    setSearch("");
    setVisibleValues(new Set());
    setEnvError("");
    setEnvMessage("");
    setImportError("");
    setPendingImport(null);
    setPasteOpen(false);
    setPasteText("");
    setPasteError("");
  }

  /** Opens the root .env (or starts it) and adds an empty row for each unset variable. */
  async function addUnsetToRootEnv() {
    const names = unsetVariables.map((v) => v.name);
    if (envPath.trim() !== ".env") {
      if (!(await confirmDiscardDraft())) return;
      const rootEnv = envFiles.find((file) => file.relativePath === ".env");
      if (rootEnv) editEnvFile(rootEnv);
      else beginNewEnvFile();
    }
    setSearch("");
    setEnvVariables((variables) => {
      const present = new Set(variables.map((v) => v.key.trim()));
      const kept = variables.filter((v) => v.key.trim() || v.value);
      return [...kept, ...names.filter((name) => !present.has(name)).map((key) => ({ key, value: "" }))];
    });
  }

  async function confirmDiscardDraft(): Promise<boolean> {
    if (!envDraftChanged) return true;
    return confirm({
      title: "Discard unsaved env changes?",
      description: "Changes in the current env file have not been saved.",
      confirmLabel: "Discard",
      destructive: true,
    });
  }

  async function selectEnvFile(envFile: ProjectEnvFile) {
    if (envFile.id === editingEnvId) return;
    if (!(await confirmDiscardDraft())) return;
    editEnvFile(envFile);
  }

  async function startNewEnvFile() {
    if (!(await confirmDiscardDraft())) return;
    beginNewEnvFile();
  }

  function resetDraft() {
    if (selectedEnvFile) editEnvFile(selectedEnvFile);
    else {
      setEnvPath(draftPath);
      setEnvVariables([{ ...EMPTY_VARIABLE }]);
      setVisibleValues(new Set());
      setEnvError("");
      setEnvMessage("");
      setImportError("");
      setPendingImport(null);
      setPasteOpen(false);
      setPasteText("");
      setPasteError("");
    }
  }

  function updateEnvVariable(index: number, field: keyof EnvVariable, value: string) {
    setEnvVariables((variables) => variables.map((variable, itemIndex) => (
      itemIndex === index ? { ...variable, [field]: value } : variable
    )));
  }

  function removeEnvVariable(index: number) {
    setEnvVariables((variables) => variables.length === 1
      ? [{ ...EMPTY_VARIABLE }]
      : variables.filter((_variable, itemIndex) => itemIndex !== index));
    setVisibleValues(new Set());
  }

  function toggleValue(index: number) {
    setVisibleValues((current) => {
      const next = new Set(current);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }

  async function copyValue(variable: EnvVariable) {
    try {
      await navigator.clipboard.writeText(variable.value);
      setEnvMessage(`${variable.key || "Value"} copied.`);
    } catch {
      setEnvError("Clipboard access was denied.");
    }
  }

  async function prepareImportFile(file: File) {
    if (!(await confirmDiscardDraft())) return;
    const parsed = parseEnvText(await file.text());
    if (parsed.length === 0) {
      setEnvError("No KEY=value pairs found in the selected file.");
      return;
    }
    const suggestedPath = file.name.endsWith(".env") ? file.name : ".env";
    setImportError("");
    setPendingImport({ sourceName: file.name, relativePath: suggestedPath, variables: parsed });
  }

  function applyPendingImport() {
    if (!pendingImport) return;
    const normalizedPath = normalizeEnvRelativePath(pendingImport.relativePath);
    if (!normalizedPath) {
      setImportError("Path must be a relative .env file and cannot contain ..");
      return;
    }
    setEditingEnvId(null);
    setEnvPath(normalizedPath);
    setEnvVariables(pendingImport.variables);
    setVisibleValues(new Set());
    setEnvError("");
    setSearch("");
    setEnvMessage(`Imported ${pendingImport.variables.length} variables into the draft.`);
    setPendingImport(null);
    setImportError("");
  }

  function applyPastedVariables() {
    const parsed = parseEnvText(pasteText);
    if (parsed.length === 0) {
      setPasteError("No KEY=value pairs found to parse.");
      return;
    }

    const next = envVariables
      .filter((variable) => variable.key.trim() || variable.value)
      .map((variable) => ({ ...variable, key: variable.key.trim() }));
    const indexByKey = new Map(next.map((variable, index) => [variable.key, index]));
    let added = 0;
    let updated = 0;

    for (const variable of parsed) {
      const existingIndex = indexByKey.get(variable.key);
      if (existingIndex === undefined) {
        indexByKey.set(variable.key, next.length);
        next.push(variable);
        added += 1;
      } else {
        next[existingIndex] = variable;
        updated += 1;
      }
    }

    setEnvVariables(next.length > 0 ? next : [{ ...EMPTY_VARIABLE }]);
    setSearch("");
    setVisibleValues(new Set());
    setPasteText("");
    setPasteError("");
    setPasteOpen(false);
    setEnvMessage(`Draft updated. ${added} added${updated ? `, ${updated} replaced` : ""}.`);
  }

  async function saveEnvFile(event: React.FormEvent) {
    event.preventDefault();
    const variables = envVariables
      .map((variable) => ({ key: variable.key.trim(), value: variable.value }))
      .filter((variable) => variable.key || variable.value);

    setSavingEnv(true);
    setEnvError("");
    setEnvMessage("");
    try {
      const payload = { relativePath: envPath, variables };
      const saved = editingEnvId
        ? await api.updateProjectEnvFile(projectId, editingEnvId, payload)
        : await api.createProjectEnvFile(projectId, payload);
      const nextFiles = editingEnvId
        ? envFiles.map((file) => file.id === saved.id ? saved : file)
        : [...envFiles, saved];
      onEnvFilesChange(nextFiles.sort((a, b) => a.relativePath.localeCompare(b.relativePath)));
      void queryClient.invalidateQueries({ queryKey: queryKeys.projectComposePolicy(projectId) });
      void queryClient.invalidateQueries({ queryKey: ["project", projectId, "compose-variables"] });
      setEditingEnvId(saved.id);
      setLastSaved(saved.id);
      setEnvPath(saved.relativePath);
      setEnvVariables(editableVariables(saved));
      setVisibleValues(new Set());
    } catch (error) {
      setEnvError(error instanceof ApiError ? error.message : "Failed to save env file");
    } finally {
      setSavingEnv(false);
    }
  }

  async function deleteEnvFile(envFile: ProjectEnvFile) {
    const ok = await confirm({
      title: `Delete ${envFile.relativePath}?`,
      description: "This removes the saved .env configuration from this project.",
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!ok) return;
    setEnvError("");
    setEnvMessage("");
    try {
      await api.deleteProjectEnvFile(projectId, envFile.id);
      const nextFiles = envFiles.filter((file) => file.id !== envFile.id);
      onEnvFilesChange(nextFiles);
      void queryClient.invalidateQueries({ queryKey: queryKeys.projectComposePolicy(projectId) });
      void queryClient.invalidateQueries({ queryKey: ["project", projectId, "compose-variables"] });
      const next = nextFiles[0];
      setEditingEnvId(next?.id ?? null);
      setDraftPath(".env");
      setEnvPath(next?.relativePath ?? ".env");
      setEnvVariables(editableVariables(next));
      setVisibleValues(new Set());
      setEnvMessage(`${envFile.relativePath} deleted.`);
    } catch (error) {
      setEnvError(error instanceof ApiError ? error.message : "Failed to delete env file.");
    }
  }

  async function requestClose() {
    if (!(await confirmDiscardDraft())) return;
    onClose();
  }

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (pendingImport) {
        setPendingImport(null);
        return;
      }
      void requestClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  });

  return (
    <div className="confirm-backdrop" role="presentation" onMouseDown={() => void requestClose()}>
      <section
        className={cn(styles.panel, dragActive && styles.panelDragActive)}
        role="dialog"
        aria-modal="true"
        aria-label={`Environment manager — ${projectName}`}
        onMouseDown={(event) => event.stopPropagation()}
        onDragEnter={(event) => { event.preventDefault(); setDragActive(true); }}
        onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; setDragActive(true); }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragActive(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setDragActive(false);
          const file = event.dataTransfer.files[0];
          if (file) void prepareImportFile(file);
        }}
      >
        {dragActive && <div className={styles.dropOverlay}><Upload size={24} /> Drop an env file to import</div>}
        <header className={styles.header}>
          <div className={styles.heading}>
            <FileText size={16} />
            <div>
              <h2>Environment Manager</h2>
              <p>{projectName} · {envFiles.length} files · {envFiles.reduce((total, file) => total + file.variables.length, 0)} variables</p>
            </div>
          </div>
          <Button type="button" variant="ghost" size="icon-xs" className="touch-icon" onClick={() => void requestClose()} title="Close" aria-label="Close environment manager">
            <X size={14} />
          </Button>
        </header>

        <div className={styles.toolbar}>
          <label className={styles.searchBox}>
            <Search size={14} />
            <Input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search file paths, keys, and values"
              aria-label="Search all project environment files"
              autoFocus
            />
          </label>
          {normalizedSearch && (
            <span className={styles.searchSummary}>{searchMatches.length} files · {variableMatchCount} variable matches</span>
          )}
          <div className={styles.toolbarActions}>
            <Button type="button" variant="outline" size="xs" onClick={() => void startNewEnvFile()}>
              <Plus size={12} /> New file
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => importInputRef.current?.click()}
            >
              <Upload size={12} /> Import file
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => {
                setPasteError("");
                setPasteOpen((open) => !open);
              }}
            >
              <ClipboardPaste size={12} /> Paste .env text
            </Button>
            <input
              ref={importInputRef}
              className={styles.hiddenFileInput}
              type="file"
              accept=".env,text/plain"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void prepareImportFile(file);
              }}
            />
          </div>
        </div>

        <div className={styles.workspace}>
          <aside className={styles.fileRail}>
            <div className={styles.railHeader}>
              <span>{normalizedSearch ? "Matches" : "Configured files"}</span>
              <span>{visibleFiles.length}{normalizedSearch && hiddenFileCount > 0 ? ` +${hiddenFileCount}` : ""}</span>
            </div>
            {visibleFiles.length === 0 ? (
              <div className={styles.railEmpty}>{normalizedSearch ? "No matching env files or variables." : "No env files yet."}</div>
            ) : visibleFiles.map((envFile) => {
              const match = normalizedSearch ? searchMatches.find((item) => item.file.id === envFile.id) : undefined;
              return (
                <button
                  type="button"
                  className={cn(styles.fileButton, editingEnvId === envFile.id && styles.fileButtonActive)}
                  key={envFile.id}
                  onClick={() => void selectEnvFile(envFile)}
                >
                  <span className={styles.fileName}><FileText size={13} /><span>{envFile.relativePath}</span></span>
                  <span className={styles.fileMeta}>
                    {normalizedSearch
                      ? `${match?.variableMatches.length ?? 0} matches${envFile.variables.length - (match?.variableMatches.length ?? 0) > 0 ? ` · +${envFile.variables.length - (match?.variableMatches.length ?? 0)} not matching` : ""}`
                      : `${envFile.variables.length} variables`}
                  </span>
                </button>
              );
            })}
          </aside>

          <form onSubmit={(event) => void saveEnvFile(event)} className={styles.editorPanel}>
            <div className={styles.editorTopbar}>
              <div>
                <div className={styles.editorTitle}>{selectedEnvFile ? selectedEnvFile.relativePath : "New env file"}</div>
                <div className="muted-text">{filledEnvVariables.length} populated variables {envDraftChanged ? "· Unsaved changes" : ""}</div>
              </div>
              {selectedEnvFile && (
                <Button type="button" variant="outline" size="xs" className={styles.deleteButton} onClick={() => void deleteEnvFile(selectedEnvFile)}>
                  <Trash2 size={12} /> Delete file
                </Button>
              )}
            </div>

            {envError && <div className="alert alert-error" role="alert">{envError}</div>}
            {envMessage && <p className={styles.searchSummary} role="status">{envMessage}</p>}

            {unsetVariables.length > 0 && (
              <div className={styles.unsetVariables}>
                <span>
                  The Compose file uses {unsetVariables.length === 1 ? "a variable" : `${unsetVariables.length} variables`} that
                  the project's root <span className="mono">.env</span> doesn't define:{" "}
                  {unsetVariables.map((v, i) => (
                    <span key={v.name}>{i > 0 ? ", " : ""}<span className="mono">{v.name}</span>{v.required ? " (required)" : ""}</span>
                  ))}
                  . Compose fills <span className="mono">{"${VAR}"}</span> only from that file (not from <span className="mono">env_file:</span>),
                  so these are left empty, or take a value from Stackport's own environment if it has one by that name.
                </span>
                <Button type="button" variant="outline" size="xs" onClick={() => void addUnsetToRootEnv()}>
                  <Plus size={12} /> Add to .env
                </Button>
              </div>
            )}

            {envFiles.find((file) => file.id === editingEnvId)?.unreadable && (
              <div className="alert alert-error">
                The stored values of this file cannot be decrypted with the configured keys, so they are not shown and it cannot be saved over.
                Restore the key (ENCRYPTION_KEY, or the old one as ENCRYPTION_KEY_PREVIOUS), or delete the file and create it again.
              </div>
            )}

            <div className={styles.pathRow}>
              <div className="field field-wide">
                <label htmlFor="environment-path">Relative .env path</label>
                <Input id="environment-path" type="text" placeholder="services/api/.env" value={envPath} onChange={(event) => setEnvPath(event.target.value)} required />
              </div>
              <Button type="button" variant="outline" size="xs" onClick={() => {
                setSearch("");
                setEnvVariables((variables) => [...variables, { ...EMPTY_VARIABLE }]);
              }}>
                <Plus size={12} /> Variable
              </Button>
            </div>

            {pasteOpen && (
              <div className={styles.pastePanel}>
                <div className={styles.pasteHeader}>
                  <div>
                    <strong>Paste env contents</strong>
                    <span>Parsing adds new keys and replaces matching keys in this draft. Save the file to apply the changes.</span>
                  </div>
                  <Button type="button" variant="ghost" size="icon-xs" onClick={() => {
                    setPasteOpen(false);
                    setPasteError("");
                  }} title="Close parser" aria-label="Close parser">
                    <X size={12} />
                  </Button>
                </div>
                {pasteError && <div className="alert alert-error">{pasteError}</div>}
                <textarea
                  className={styles.pasteTextarea}
                  aria-label="Environment text to parse"
                  value={pasteText}
                  onChange={(event) => { setPasteText(event.target.value); setPasteError(""); }}
                  placeholder={"API_URL=https://example.com\nJWT_SECRET=..."}
                  autoFocus
                />
                <div className={styles.editorActions}>
                  <Button type="button" size="xs" onClick={applyPastedVariables} disabled={!pasteText.trim()}>
                    <ClipboardPaste size={12} /> Merge into draft
                  </Button>
                </div>
              </div>
            )}

            <div className={styles.variableTable}>
              {normalizedSearch && (
                <div className={styles.variableMatchSummary}>
                  {visibleVariableEntries.length} matching{hiddenVariableCount > 0 ? ` · +${hiddenVariableCount} not matching` : ""}
                </div>
              )}
              <div className={styles.variableHeader}><span>Key</span><span>Value</span><span aria-hidden="true" /></div>
              {visibleVariableEntries.length === 0 && normalizedSearch && (
                <div className={styles.noVariableMatches}>No variables in this file match the search.</div>
              )}
              {visibleVariableEntries.map(({ variable, index }) => (
                <div className={styles.variableRow} key={index}>
                  <Input type="text" aria-label={`Variable ${index + 1} name`} placeholder="KEY" value={variable.key} onChange={(event) => updateEnvVariable(index, "key", event.target.value)} />
                  <div className={styles.valueField}>
                    <Input
                      type={visibleValues.has(index) ? "text" : "password"}
                      aria-label={variable.key ? `Value for ${variable.key}` : `Variable ${index + 1} value`}
                      placeholder="value"
                      value={variable.value}
                      onChange={(event) => updateEnvVariable(index, "value", event.target.value)}
                    />
                    <Button type="button" variant="ghost" size="icon-xs" onClick={() => toggleValue(index)} title={visibleValues.has(index) ? "Hide value" : "Show value"} aria-label={visibleValues.has(index) ? `Hide ${variable.key || "value"}` : `Show ${variable.key || "value"}`}>
                      {visibleValues.has(index) ? <EyeOff size={13} /> : <Eye size={13} />}
                    </Button>
                    <Button type="button" variant="ghost" size="icon-xs" onClick={() => void copyValue(variable)} disabled={!variable.value} title="Copy value" aria-label={`Copy ${variable.key || "value"}`}>
                      <Copy size={13} />
                    </Button>
                    {variable.value ? (
                      <Button type="button" variant="ghost" size="icon-xs" onClick={() => updateEnvVariable(index, "value", "")} title="Clear value" aria-label={`Clear ${variable.key || "value"}`}>
                        <X size={13} />
                      </Button>
                    ) : (
                      <RandomValueButton onGenerate={(value) => updateEnvVariable(index, "value", value)} />
                    )}
                  </div>
                  <Button type="button" variant="ghost" size="icon-xs" onClick={() => removeEnvVariable(index)} title="Remove variable" aria-label={`Remove ${variable.key || "variable"}`}>
                    <Trash2 size={13} />
                  </Button>
                </div>
              ))}
            </div>

            <p className={styles.searchSummary} role="status">{savingEnv ? "Saving environment file…"
              : envDraftChanged
              ? "Unsaved draft. Saved files are used on the next deploy."
              : lastSaved !== null && lastSaved === editingEnvId ? "Saved. These values apply on the next deploy." : ""}</p>
            <footer className={styles.editorActions}>
              <Button type="button" variant="outline" size="xs" onClick={resetDraft} disabled={!envDraftChanged}>
                <X size={12} /> Reset draft
              </Button>
              <Button type="submit" size="xs" disabled={savingEnv || !envPath.trim() || !!envFiles.find((file) => file.id === editingEnvId)?.unreadable}>
                {savingEnv ? <Loader size={12} className="spin" /> : <Save size={12} />}
                {editingEnvId ? "Save file" : "Create file"}
              </Button>
            </footer>
          </form>
        </div>
        {pendingImport && (
          <div className={styles.importPromptBackdrop} role="presentation" onMouseDown={() => setPendingImport(null)}>
            <div className={styles.importPrompt} role="dialog" aria-modal="true" aria-label="Name imported env file" onMouseDown={(event) => event.stopPropagation()}>
              <div>
                <h3>Name imported env file</h3>
                <p>Start a new file draft with {pendingImport.variables.length} variables from <span className="mono">{pendingImport.sourceName}</span>.</p>
              </div>
              {importError && <div className="alert alert-error">{importError}</div>}
              <div className="field field-wide">
                <label htmlFor="import-environment-path">Relative .env path</label>
                <Input
                  id="import-environment-path"
                  type="text"
                  value={pendingImport.relativePath}
                  onChange={(event) => {
                    setImportError("");
                    setPendingImport((current) => current ? { ...current, relativePath: event.target.value } : null);
                  }}
                  placeholder="services/api/.env"
                  autoFocus
                />
              </div>
              <div className={styles.editorActions}>
                <Button type="button" variant="outline" size="xs" onClick={() => setPendingImport(null)}>Cancel</Button>
                <Button type="button" size="xs" onClick={applyPendingImport}>
                  <Upload size={12} /> Open as draft
                </Button>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
