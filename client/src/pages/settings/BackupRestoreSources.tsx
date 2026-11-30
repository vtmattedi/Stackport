import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { api } from "../../api/client";
import type { RemoteBackupObject } from "../../api/types";
import { AppSelect } from "../../components/AppSelect";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Stack } from "../../components/ui/stack";
import { Hint } from "../../components/ui/text";
import { notify } from "../../lib/notify";
import { B2_PROVIDER } from "./ExternalBackupProviders";

type Source = "file" | "local" | "external";

export function BackupRestoreSources({ busy, canCheck, upload, stage, showProviders }: {
  busy: boolean; canCheck: boolean; upload: (file: File) => Promise<void>;
  stage: (copy: () => Promise<unknown>) => Promise<void>; showProviders: () => void;
}) {
  const [source, setSource] = useState<Source>("file");
  const [file, setFile] = useState<File | null>(null);
  const [objects, setObjects] = useState<RemoteBackupObject[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [listing, setListing] = useState(false);
  const local = useQuery({ queryKey: ["backup", "restore-sources"], queryFn: api.getLocalBackupSources, enabled: source === "local" });
  const status = useQuery({ queryKey: ["backup", "scheduled"], queryFn: api.getScheduledBackups, enabled: source === "external" });

  async function list(next?: string) {
    setListing(true);
    try {
      const result = await api.listExternalBackups(B2_PROVIDER, next);
      setObjects((previous) => next ? [...(previous ?? []), ...result.objects] : result.objects);
      setCursor(result.cursor);
    } catch (error) { notify.error(error, "Could not list external backups"); }
    finally { setListing(false); }
  }

  return <Stack gap={3}>
    <Field label="Backup source">
      <AppSelect value={source} onValueChange={(value) => setSource(value as Source)} options={[
        { value: "file", label: "A file on this computer" },
        { value: "local", label: "A backup stored on this instance" },
        { value: "external", label: "External provider" },
      ]} />
    </Field>
    {source === "file" && <div className="flex flex-wrap items-end gap-2">
      <Field label="Backup file" htmlFor="restore-file">
        <Input id="restore-file" type="file" accept=".spbackup" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
      </Field>
      <Button type="button" disabled={!file || !canCheck || busy} onClick={() => { if (file) void stage(() => upload(file)); }}>Upload and check</Button>
    </div>}
    {source === "local" && <>
      {local.error && <Alert variant="destructive"><AlertDescription>{local.error.message}</AlertDescription></Alert>}
      {!local.data?.length && <Hint>{local.isFetching ? "Loading local backups…" : "No local backups are available."}</Hint>}
      {(local.data ?? []).map((backup) => <div key={backup.id} className="flex flex-wrap items-center gap-2 text-sm">
        <span>{backup.scope === "configuration" ? "Configuration" : "Configuration and project data"} · {new Date(backup.createdAt).toLocaleString()}</span>
        <Button type="button" variant="outline" size="sm" disabled={busy || !canCheck} onClick={() => void stage(() => api.selectLocalBackup(backup))}>Check backup</Button>
      </div>)}
    </>}
    {source === "external" && <>
      {status.error && <Alert variant="destructive"><AlertDescription>{status.error.message}</AlertDescription></Alert>}
      {status.data?.settings.b2 ? <>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm">Backblaze B2 · {status.data.settings.b2.bucket}</span>
          <Button type="button" variant="outline" size="sm" disabled={listing || busy} onClick={() => void list()}>List backups</Button>
        </div>
        {objects?.length === 0 && <Hint>{cursor ? "No Stackport archives on this page." : "No Stackport archives found under this prefix."}</Hint>}
        {objects?.map((object) => <div key={object.key} className="flex flex-wrap items-center gap-2 rounded border border-[var(--border)] p-2 text-sm">
          <span className="min-w-0 break-all">{object.key}</span>
          {object.modifiedAt && <Hint>{new Date(object.modifiedAt).toLocaleString()}</Hint>}
          <Button type="button" variant="outline" size="sm" disabled={busy || !canCheck} onClick={() => void stage(() => api.selectExternalBackup(B2_PROVIDER, object.key))}>Check backup</Button>
          <Button asChild variant="ghost" size="sm"><a href={api.externalBackupDownloadUrl(B2_PROVIDER, object.key)} download><Download size={14} />Download</a></Button>
        </div>)}
        {cursor && <div><Button type="button" variant="outline" size="sm" disabled={listing || busy} onClick={() => void list(cursor)}>Load more</Button></div>}
      </> : <div>
        <Hint>{status.isFetching ? "Loading provider settings…" : "Connect an external provider to list its backups."}</Hint>
        <Button type="button" variant="outline" size="sm" onClick={showProviders}>External providers</Button>
      </div>}
    </>}
    {!canCheck && <Hint>Enter or load the archive’s passphrase to check it.</Hint>}
  </Stack>;
}
