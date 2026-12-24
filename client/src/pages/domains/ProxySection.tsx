import { useEffect, useRef, useState } from "react";
import { FileText, Loader, RotateCw } from "lucide-react";
import { api, ApiError } from "../../api/client";
import type { NginxDocument, NginxDocumentKind } from "../../api/types";
import { useConfirm } from "../../components/ConfirmDialog";
import NginxCode from "../../components/NginxCode";
import { SaveBar } from "../../components/SaveBar";
import { ServiceError } from "../../components/ServiceError";
import { Button } from "../../components/ui/button";
import { Segmented } from "../../components/ui/segmented";
import { useUnsavedChanges } from "../../components/UnsavedChanges";
import { useSystem } from "../../context/SystemContext";
import { formatShortDateTime } from "../../lib/format";
import { notify } from "../../lib/notify";
import rowStyles from "../project/Ingress.module.scss";
import styles from "./Proxy.module.scss";

const NGINX_DOC_KEY = "stackport_system_nginx_doc";
const DOCUMENTS = [
  { value: "generated", label: "In use", about: "What Stackport generated from the templates and the hostnames. It is rebuilt on every change, so it is not edited here." },
  { value: "failed", label: "Failed", about: "The last generated config that did not pass the check. It was never used." },
  { value: "general", label: "Server template", about: "The part shared by every hostname. Saving rebuilds the config, checks it and loads it." },
  { value: "project", label: "Hostname template", about: "Repeated for each hostname. Saving rebuilds the config, checks it and loads it." },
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
  const confirm = useConfirm();
  const nginx = data?.nginx;
  const layer = nginx?.layer;
  const documents = DOCUMENTS.filter(({ value }) => value !== "failed" || layer?.failedConfigExists);

  const [docKind, setDocKind] = useState<NginxDocumentKind>(() => readDocumentKind());
  const [doc, setDoc] = useState<NginxDocument | null>(null);
  const [docDraft, setDocDraft] = useState("");
  const [loadingDoc, setLoadingDoc] = useState(false);
  const dirty = !!doc?.editable && docDraft !== doc.content;
  useUnsavedChanges(dirty);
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
    void loadDocument(docKind);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload when the file kind changes
  }, [docKind]);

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

  async function open(kind: NginxDocumentKind) {
    if (kind === docKind || savingDoc) return;
    if (dirty && !(await confirm({ title: "Discard your changes?", description: "The template was changed and not saved.", confirmLabel: "Discard", destructive: true }))) return;
    setDocKind(kind);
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
      setResult({ heading: ok ? "Saved and applied" : "The template was saved, but could not be applied", ok,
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
      setResult({ ...result, heading: result.ok ? "Reloaded" : result.validationOk ? "The config is valid, but the proxy could not load it" : "The config has a mistake, so it was not loaded" });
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
      setResult({ heading: final?.ok ? "Rebuilt and applied" : "The new config could not be applied", ok: !!final?.ok,
        output: final?.log || "No operation output was returned." });
      refresh();
      if (docKind === "generated") void loadDocument("generated");
    } finally {
      setApplying(false);
    }
  }

  const last = layer?.lastOperation;
  const working = applying || reloading;
  if (!nginx) return <section className={rowStyles.card}><p className={rowStyles.empty}>Loading the proxy…</p></section>;
  if (!nginx.available) return <ServiceError service="Nginx" reason={nginx.reason} />;
  const broken = nginx.configTest?.ok === false;
  const facts: [string, string][] = layer ? [
    ["Generated config", layer.targetPath],
    ["Server template", layer.generalTemplatePath ?? layer.fixedBlockPath],
    ["Hostname template", layer.projectTemplatePath ?? layer.domainTemplatePath],
    ["Earlier versions", `${layer.backupCount} in ${layer.backupDir}`],
  ] : [];

  return (
    <>
      <section className={rowStyles.card} aria-labelledby="proxy-heading">
        <header>
          <div>
            <h2 id="proxy-heading">{!nginx.active ? "The proxy is stopped" : broken ? "The proxy runs, but its config has a mistake" : "The proxy is running"}</h2>
            <p>{!nginx.active ? "No hostname answers until it starts again." : broken ? "It keeps answering with the config it loaded. The next restart would fail." : "Nginx sends every hostname to its project."}
              {last ? <> Last applied {formatShortDateTime(last.updatedAt)}{last.ok ? "." : ", which failed."}</> : null}{nginx.version ? ` Version ${nginx.version.replace(/^nginx\//i, "")}.` : ""}</p>
          </div>
          <span className={rowStyles.tools}>
            <Button type="button" variant="outline" onClick={() => void reload()} disabled={working || !layer?.exists} title="Checks the config on disk and loads it again">
              {reloading ? <Loader size={14} className="spin" /> : <RotateCw size={14} />}Reload</Button>
            <Button type="button" onClick={() => void apply()} disabled={working} title="Builds the config from the hostnames and templates, checks it, and loads it">
              {applying ? <Loader size={14} className="spin" /> : <FileText size={14} />}Rebuild and apply</Button>
          </span>
        </header>
        {result ? <div className={styles.result} role="status">
          <p data-ok={result.ok}>{result.heading}</p>
          <details open={!result.ok}><summary>Details</summary><pre className="output-block">{result.output || "No output."}</pre></details>
        </div> : ((last && !last.ok && last.output) || (broken && nginx.configTest?.output)) && <div className={styles.result}>
          <details><summary>What went wrong</summary><pre className="output-block">{broken ? nginx.configTest?.output : last?.output}</pre></details>
        </div>}
      </section>

      <section className={rowStyles.card} aria-labelledby="proxy-files-heading">
        <header>
          <div><h2 id="proxy-files-heading">Config files</h2><p>{DOCUMENTS.find(({ value }) => value === docKind)?.about}</p></div>
          <Segmented label="File" value={docKind} onChange={(kind) => void open(kind)} options={documents} />
        </header>
        <div className={styles.file}>
          <p><span className="mono">{doc?.path ?? ""}</span>{doc?.updatedAt && <> Changed {formatShortDateTime(doc.updatedAt)}.</>}</p>
          {loadingDoc ? <p><Loader size={14} className="spin inline" /> Loading…</p>
            : <>
              {docResult && !docResult.ok && <p role="alert" className="text-destructive">{docResult.output}</p>}
              {doc && (doc.editable ? <NginxCode value={docDraft} mode="editable" onChange={(next) => { setDocDraft(next); setDocResult(null); }} /> : <NginxCode value={docDraft} mode="view" />)}
            </>}
        </div>
      </section>

      {facts.length > 0 && <details className={styles.where}>
        <summary>Where the files are on the server</summary>
        <dl>{facts.map(([name, value]) => <div key={name}><dt>{name}</dt><dd className="mono">{value}</dd></div>)}</dl>
      </details>}
      <SaveBar shown={dirty} saving={savingDoc} saveLabel="Save and apply" disabled={working} onSave={() => void saveTemplate()} onDiscard={() => { setDocDraft(doc?.content ?? ""); setDocResult(null); }} />
    </>
  );
}
