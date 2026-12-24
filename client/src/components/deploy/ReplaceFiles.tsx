import { useState } from "react";
import { Plus, X } from "lucide-react";
import { api } from "../../api/client";
import { waitForActionResult } from "../../context/ActionTracker";
import { notify } from "../../lib/notify";
import { Button } from "../ui/button";
import { Field } from "../ui/field";
import { Input } from "../ui/input";
import styles from "./DeployPanel.module.scss";

interface SupportFile { file: File | null; path: string }

/** The files that replace an uploaded project's own. */
export function useReplacementFiles(instanceId: number) {
  const [compose, setCompose] = useState<File | null>(null);
  const [support, setSupport] = useState<SupportFile[]>([]);
  return {
    compose, setCompose, support, setSupport,
    ready: compose !== null,
    async upload() {
      if (!compose) return;
      const files = support.filter((item): item is { file: File; path: string } => item.file !== null && item.path.trim() !== "")
        .map((item) => ({ file: item.file, path: item.path.trim() }));
      try {
        const started = await api.uploadProjectCompose(instanceId, compose, files);
        if (!started.started) throw new Error(started.error ?? "Something is already running on this project.");
        if (started.action) await waitForActionResult(started.action.id);
      } catch (error) {
        notify.error(error, "The files could not be uploaded");
      }
    },
  };
}

export function ReplaceFilesFields({ files }: { files: ReturnType<typeof useReplacementFiles> }) {
  const { support, setSupport, setCompose } = files;
  const update = (index: number, patch: Partial<SupportFile>) => setSupport(support.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  return <>
    <Field label="Compose file" htmlFor="replace-compose">
      <input id="replace-compose" type="file" accept=".yml,.yaml" onChange={(event) => setCompose(event.target.files?.[0] ?? null)} />
    </Field>
    <Field label="Other files" hint="The whole folder is replaced, so add every file the project needs, not only the changed ones.">
      <div className={styles.files}>
        {support.map((item, index) => (
          <div key={index} className={styles.file}>
            <input type="file" aria-label={`File ${index + 1}`} onChange={(event) => {
              const file = event.target.files?.[0] ?? null;
              update(index, { file, ...(item.path === "" && file ? { path: file.name } : {}) });
            }} />
            <Input aria-label={`Path of file ${index + 1}`} placeholder="nginx/nginx.conf" value={item.path} onChange={(event) => update(index, { path: event.target.value })} />
            <Button type="button" variant="ghost" size="icon" aria-label={`Remove file ${index + 1}`} onClick={() => setSupport(support.filter((_, i) => i !== index))}><X size={14} /></Button>
          </div>
        ))}
        <div><Button type="button" variant="outline" size="sm" onClick={() => setSupport([...support, { file: null, path: "" }])}><Plus size={13} />Add a file</Button></div>
      </div>
    </Field>
  </>;
}
