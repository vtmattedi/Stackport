import { useEffect, useRef, useState } from "react";
import { AlertCircle, Eye, FileText, Layers, Loader, RefreshCw, RotateCw, Save, Settings } from "lucide-react";
import { api, ApiError } from "../../api/client";
import type { NginxDocument, NginxDocumentKind } from "../../api/types";
import { AppSelect } from "../../components/AppSelect";
import { Disclosure } from "../../components/Disclosure";
import NginxCode from "../../components/NginxCode";
import { ServiceError } from "../../components/ServiceError";
import { StatusChip } from "../../components/StatusChip";
import { SubShellSectionHeader } from "../../components/SubShell";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Stack } from "../../components/ui/stack";
import { Tabs, TabsList, TabsTrigger } from "../../components/ui/tabs";
import { Hint, Prose } from "../../components/ui/text";
import { useSystem } from "../../context/SystemContext";
import { formatShortDateTime } from "../../lib/format";
import { notify } from "../../lib/notify";
import { OutputBlock } from "../../components/OutputBlock";
import styles from "../server/Docker.module.scss";

const NGINX_DOC_KEY = "stackport_system_nginx_doc";
const DOCUMENTS = [
  { value: "generated", label: "Generated", icon: Eye, title: "Inspect generated sites-available/default" },
  { value: "failed", label: "Failed", icon: AlertCircle, title: "Inspect the last generated config that failed validation or reload" },
  { value: "general", label: "General", icon: Settings, title: "Edit the general config template" },
  { value: "project", label: "Project", icon: FileText, title: "Edit the per-project block template" },
] as const;

function readDocumentKind(): NginxDocumentKind {
  try {
    const value = localStorage.getItem(NGINX_DOC_KEY);
    if (value === "generated" || value === "failed" || value === "general" || value === "project") return value;
    if (value === "fixed") return "general";
    if (value === "domain") return "project";
    return "generated";
  } catch {
    return "generated";
  }
}

/** Domains > Proxy: how the Nginx configuration is generated, checked and reloaded. */
export function ProxySection() {
  const { system: data, refreshSystem: refresh, applyNginx } = useSystem();
  const nginx = data?.nginx;
  const layer = nginx?.layer;
  const documents = DOCUMENTS.filter(({ value }) => value !== "failed" || layer?.failedConfigExists);

  const [docKind, setDocKind] = useState<NginxDocumentKind>(() => readDocumentKind());
  const [filesOpen, setFilesOpen] = useState(false);
  const [doc, setDoc] = useState<NginxDocument | null>(null);
  const [docDraft, setDocDraft] = useState("");
  const [loadingDoc, setLoadingDoc] = useState(false);
  const docRequest = useRef(0);
  const [savingDoc, setSavingDoc] = useState(false);
  const [docResult, setDocResult] = useState<{ ok: boolean; output: string } | null>(null);
  const [reloading, setReloading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [result, setResult] = useState<{ heading: string; ok: boolean; output: string } | null>(null);

  useEffect(() => {
    try { localStorage.setItem(NGINX_DOC_KEY, docKind); } catch { /* a remembered tab is a convenience */ }
  }, [docKind]);

  useEffect(() => {
    if (filesOpen) void loadDocument(docKind);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload when the file kind changes or the editor is opened
  }, [docKind, filesOpen]);

  useEffect(() => {
    if (docKind === "failed" && layer && !layer.failedConfigExists) setDocKind("generated");
  }, [layer, docKind]);

  async function loadDocument(kind: NginxDocumentKind = docKind) {
    const request = ++docRequest.current;
    setLoadingDoc(true);
    setDoc(null);
    setDocDraft("");
    setDocResult(null);
    try {
      const document = await api.getNginxDocument(kind);
      if (request !== docRequest.current) return;
      setDoc(document);
      setDocDraft(document.content);
    } catch (err) {
      if (request !== docRequest.current) return;
      setDocResult({ ok: false, output: err instanceof ApiError ? err.message : "Failed to load nginx file" });
    } finally {
      if (request === docRequest.current) setLoadingDoc(false);
    }
  }

  async function saveTemplate() {
    if (docKind !== "general" && docKind !== "project") return;
    const toastId = notify.loading(`Saving ${docKind} template...`);
    setSavingDoc(true);
    setApplying(true);
    setDocResult(null);
    setResult(null);
    try {
      const document = await api.updateNginxTemplate(docKind, docDraft);
      setDoc(document);
      setDocDraft(document.content);
      notify.success(`Saved ${document.path}.`, { id: toastId });
      const final = await applyNginx();
      const ok = final?.ok ?? false;
      setResult({ heading: ok ? "Template saved and applied" : "Template saved. Apply failed.", ok,
        output: [`Saved ${document.path}`, final?.log ?? ""].filter(Boolean).join("\n") });
      refresh();
    } catch (err) {
      const message = err instanceof ApiError ? err.message : "Failed to save nginx template";
      setDocResult({ ok: false, output: message });
      notify.error(err, "Failed to save nginx template", { id: toastId });
    } finally {
      setSavingDoc(false);
      setApplying(false);
    }
  }

  async function reload() {
    const toastId = notify.loading("Reloading nginx...");
    setReloading(true);
    setResult(null);
    try {
      const result = await api.reloadNginx();
      setResult({ ...result, heading: result.ok ? "Current config reloaded" : result.validationOk ? "Validation passed. Reload failed." : "Current config failed validation" });
      if (result.ok) {
        notify.success("Nginx reloaded.", { id: toastId });
        refresh();
      } else {
        notify.error(new Error(result.output || "Reload failed"), "Nginx reload failed", { id: toastId });
      }
    } catch (err) {
      setResult({ heading: "Reload failed", ok: false, output: err instanceof ApiError ? err.message : "Reload failed" });
      notify.error(err, "Nginx reload failed", { id: toastId });
    } finally {
      setReloading(false);
    }
  }

  async function apply() {
    setApplying(true);
    setResult(null);
    try {
      const final = await applyNginx();
      setResult({ heading: final?.ok ? "Config generated and applied" : "Generate and apply failed", ok: !!final?.ok,
        output: final?.log || "No operation output was returned." });
      refresh();
      if (docKind === "generated" && filesOpen) void loadDocument("generated");
    } finally {
      setApplying(false);
    }
  }

  const applied = !!layer?.lastOperation;
  return (
    <>
      <SubShellSectionHeader
        title="Nginx"
        icon={Layers}
        meta={(
          <>
            {nginx?.version && <span className="mono muted-text">{nginx.version}</span>}
            {nginx?.available !== undefined && <StatusChip ok={!!nginx.available} labels={["available", "unavailable"]} />}
            {nginx?.available && nginx.active !== undefined && <StatusChip ok={nginx.active} labels={["active", "inactive"]} />}
          </>
        )}
        description="Nginx runs in the stackport-nginx container and sends every hostname to its project."
      />
      {!nginx ? (
        <Loader size={14} className="spin" />
      ) : !nginx.available ? (
        <ServiceError service="Nginx" reason={nginx.reason} />
      ) : (
        <Stack gap={4}>
          <section className="card mb-0!" aria-labelledby="nginx-config-heading">
            <h3 className="card-title" id="nginx-config-heading">Config &amp; reload</h3>
            <Stack gap={3}>
              <div className="form-fields">
                <Stack gap={2}>
                  <Hint>Build a config from Stackport's routes and templates, validate it, then reload Nginx.</Hint>
                  <div className="form-actions"><Button type="button" size="sm" onClick={() => void apply()} disabled={applying || reloading}>
                    {applying ? <Loader size={13} className="spin" /> : <FileText size={13} />} Generate and apply
                  </Button></div>
                </Stack>
                <Stack gap={2}>
                  <Hint>Validate and reload the installed file.</Hint>
                  <div className="form-actions"><Button type="button" variant="outline" size="sm" onClick={() => void reload()} disabled={reloading || applying || !layer?.exists}>
                    {reloading ? <Loader size={13} className="spin" /> : <RotateCw size={13} />} Reload current config
                  </Button></div>
                </Stack>
              </div>
              {result && <div role="status">
                <p className="text-sm font-medium mb-2">{result.heading}</p>
                <OutputBlock output={result.output} ok={result.ok} onDismiss={() => setResult(null)} />
              </div>}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                {applied
                  ? <StatusChip ok={layer!.lastOperation!.ok} labels={["last apply worked", "last apply failed"]} />
                  : <Badge variant="outline" className="text-[var(--dim)]">not applied yet</Badge>}
                {layer?.lastOperation && (
                  <span className="text-xs text-[var(--dim)]">{formatShortDateTime(layer.lastOperation.updatedAt)} · {layer.lastOperation.restartCount} {layer.lastOperation.restartCount === 1 ? "restart" : "restarts"}</span>
                )}
                {nginx.configTest && <StatusChip ok={nginx.configTest.ok} labels={["installed config validates", "installed config fails validation"]} />}
              </div>
              {!applied && <Hint>No apply result recorded yet.</Hint>}
              {layer?.lastOperation?.output && (
                <Disclosure title="Last apply output" meta={layer.lastOperation.ok ? undefined : "failed"}>
                  <pre className={`output-block${layer.lastOperation.ok ? "" : " output-stderr"}`} style={{ fontSize: "0.76em" }}>{layer.lastOperation.output}</pre>
                </Disclosure>
              )}
              {nginx.configTest?.output && (
                <Disclosure title="Installed config validation output">
                  <pre className="output-block" style={{ fontSize: "0.78em" }}>{nginx.configTest.output}</pre>
                </Disclosure>
              )}
            </Stack>
          </section>

          {layer && (
            <Disclosure title="Where the files are" meta="paths and backups">
              <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-[max-content_1fr]">
                {([
                  ["Generated config", layer.targetPath],
                  ["General template", layer.generalTemplatePath ?? layer.fixedBlockPath],
                  ["Project template", layer.projectTemplatePath ?? layer.domainTemplatePath],
                  ["Backups", `${layer.backupCount} in ${layer.backupDir}`],
                ] as const).map(([name, value]) => (
                  <div key={name} className="contents">
                    <dt className="text-xs text-[var(--dim)]">{name}</dt>
                    <dd className="mono break-all">{value}</dd>
                  </div>
                ))}
              </dl>
            </Disclosure>
          )}

          <Disclosure title="Inspect config files and templates" meta={docKind} open={filesOpen} onOpenChange={setFilesOpen}>
            <Stack gap={3}>
              <Prose>Look at what was generated, or edit the templates the config is generated from. Saving a template applies it.</Prose>
              <div className={styles.nginxDocHeader}>
                <div className={styles.nginxDocPicker}>
                  <label htmlFor="nginx-document-kind">File to view</label>
                  <AppSelect id="nginx-document-kind" value={docKind} onValueChange={(value) => setDocKind(value as NginxDocumentKind)} options={documents} disabled={savingDoc} />
                </div>
                <Tabs className={styles.nginxDocTabs} value={docKind} onValueChange={(value) => setDocKind(value as NginxDocumentKind)}>
                  <TabsList aria-label="Nginx files">
                    {documents.map(({ value, label, icon: Icon, title }) => (
                      <TabsTrigger key={value} value={value} className={value === "failed" ? styles.failedDocTab : undefined} title={title} disabled={savingDoc}>
                        <Icon size={12} />{label}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </Tabs>
                <div className="form-actions">
                  <Button type="button" variant="outline" size="xs" onClick={() => void loadDocument()} disabled={loadingDoc || savingDoc}>
                    {loadingDoc ? <Loader size={12} className="spin" /> : <RefreshCw size={12} />}
                    Refresh file
                  </Button>
                  {doc?.editable && (
                    <Button type="button" variant="outline" size="xs" onClick={() => void saveTemplate()} disabled={savingDoc || applying || reloading || docDraft === doc.content}>
                      {savingDoc ? <Loader size={12} className="spin" /> : <Save size={12} />}
                      Save and apply
                    </Button>
                  )}
                </div>
              </div>
              <div className={styles.nginxDocMeta}>
                <span className="mono path-text">{doc?.path ?? "No file loaded"}</span>
                {doc?.sizeBytes != null && <span className="mono">{doc.sizeBytes} bytes</span>}
                {doc?.updatedAt && <span className="mono">{formatShortDateTime(doc.updatedAt)}</span>}
              </div>
              {loadingDoc ? (
                <div className="empty" style={{ padding: 18 }}><Loader size={16} className="spin" /></div>
              ) : doc?.editable ? (
                <NginxCode value={docDraft} mode="editable" onChange={setDocDraft} />
              ) : (
                <NginxCode value={docDraft} mode="view" />
              )}
              {docResult && <OutputBlock output={docResult.output} ok={docResult.ok} onDismiss={() => setDocResult(null)} />}
            </Stack>
          </Disclosure>
        </Stack>
      )}
    </>
  );
}
