import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { KeyRound, Loader } from "lucide-react";
import { api } from "../../../api/client";
import type { BackupScheduleSettings } from "../../../api/types";
import { AppSelect } from "../../../components/AppSelect";
import { useConfirm } from "../../../components/ConfirmDialog";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import { Field } from "../../../components/ui/field";
import { Input } from "../../../components/ui/input";
import { Stack } from "../../../components/ui/stack";
import { Panel } from "../../../components/ui/panel";
import { notify } from "../../../lib/notify";
import { SecretInput } from "../../../components/SecretInput";

import { SwitchRow } from "../../project/settings/parts";
import styles from "./Backups.module.scss";

export const B2_PROVIDER = "backblaze-b2";

type Connection = BackupScheduleSettings["b2"];

export function DestinationPanel({ open, onClose, connection, reload }: { open: boolean; onClose: () => void; connection: Connection; reload: () => Promise<unknown> }) {
  return (
    <Panel open={open} onOpenChange={(next) => { if (!next) onClose(); }} title="Copy to Backblaze B2" description="A private bucket outside this server. Finished backups are copied there, and you can restore from it.">
      <BackblazeConnection key={connection?.revision ?? "new"} connection={connection} reload={reload} />
    </Panel>
  );
}

function BackblazeConnection({ connection, reload }: { connection: Connection; reload: () => Promise<unknown> }) {
  const credentials = useQuery({ queryKey: ["backup", "provider-credentials"], queryFn: api.listCredentials });
  const options = (credentials.data ?? []).filter((credential) => credential.type === "backblaze_b2")
    .map((credential) => ({ value: String(credential.id), label: credential.alias }));
  const [region, setRegion] = useState(connection?.region ?? "");
  const [bucket, setBucket] = useState(connection?.bucket ?? "");
  const [prefix, setPrefix] = useState(connection?.prefix ?? "");
  const [credential, setCredential] = useState(connection ? String(connection.credentialId) : "");
  const [enabled, setEnabled] = useState(connection?.enabled ?? false);
  const [adding, setAdding] = useState(false);
  const [alias, setAlias] = useState("");
  const [keyId, setKeyId] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [connectionResult, setConnectionResult] = useState<{ draft: string; ok: boolean; message: string } | null>(null);
  const confirm = useConfirm();
  const destination = { region, bucket, prefix, credentialId: Number(credential), enabled };
  const draft = JSON.stringify(destination);

  async function addCredential(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const item = await api.createCredential({ type: "backblaze_b2", alias: alias.trim(), username: keyId, secret });
      await credentials.refetch();
      setCredential(String(item.id));
      setAdding(false);
      setAlias("");
      setKeyId("");
      setSecret("");
      notify.success("Backblaze B2 credential saved.");
    } catch (error) { notify.error(error, "Could not save the credential"); }
    finally { setBusy(false); }
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setConnectionResult(null);
    try {
      const { b2 } = await api.updateBackupSchedule({ b2: destination });
      if (b2) { setRegion(b2.region); setBucket(b2.bucket); setPrefix(b2.prefix); }
      await reload();
      notify.success("Backblaze B2 connection saved.");
    } catch (error) { setConnectionResult({ draft, ok: false, message: error instanceof Error ? error.message : "Could not save the connection." }); }
    finally { setBusy(false); }
  }
  async function test() {
    setBusy(true);
    setConnectionResult(null);
    try {
      const { verified } = await api.testBackupDestination(B2_PROVIDER, destination);
      setConnectionResult({ draft, ok: true, message: verified === "list-and-write"
        ? "It works: Stackport can list and upload."
        : "Stackport can list what is there. Uploading was not tried." });
    } catch (error) { setConnectionResult({ draft, ok: false, message: error instanceof Error ? error.message : "Backblaze B2 connection test failed." }); }
    finally { setBusy(false); }
  }
  async function disconnect() {
    if (!(await confirm({ title: "Disconnect Backblaze B2?", description: "This turns off remote uploads and removes the connection. Earlier backups and the saved credential remain available.", confirmLabel: "Disconnect", destructive: true }))) return;
    setBusy(true);
    setConnectionResult(null);
    try { await api.updateBackupSchedule({ b2: null }); setEnabled(false); await reload(); }
    catch (error) { notify.error(error, "Could not disconnect Backblaze B2"); }
    finally { setBusy(false); }
  }

  return <Stack gap={4}>
    {adding && <form onSubmit={addCredential} className="rounded border border-[var(--border)] p-3">
      <Stack gap={3}>
        <div className={styles.pair}>
          <Field label="Name for this key" htmlFor="b2-alias"><Input id="b2-alias" required pattern="[A-Za-z0-9_-]+" maxLength={64} value={alias} onChange={(event) => setAlias(event.target.value)} /></Field>
          <Field label="Application key ID" htmlFor="b2-id"><Input id="b2-id" required maxLength={256} value={keyId} onChange={(event) => setKeyId(event.target.value)} /></Field>
          <Field label="Application key" htmlFor="b2-secret"><SecretInput id="b2-secret" required value={secret} onChange={setSecret} autoComplete="new-password" /></Field>
        </div>
        <div className="flex gap-2">
          <Button type="submit" disabled={busy}>Save key</Button>
          <Button type="button" variant="ghost" onClick={() => { setAdding(false); setKeyId(""); setSecret(""); }}>Cancel</Button>
        </div>
      </Stack>
    </form>}
    <form onSubmit={save}>
      <fieldset disabled={busy} className="min-w-0">
        <Stack gap={3}>
          <div className={styles.pair}>
            <Field label="Region or endpoint" htmlFor="b2-region"><Input id="b2-region" required placeholder="us-west-004" value={region} onChange={(event) => setRegion(event.target.value)} /></Field>
            <Field label="Bucket" htmlFor="b2-bucket"><Input id="b2-bucket" required value={bucket} onChange={(event) => setBucket(event.target.value)} /></Field>
            <Field label="Folder in the bucket (optional)" htmlFor="b2-prefix"><Input id="b2-prefix" value={prefix} onChange={(event) => setPrefix(event.target.value)} /></Field>
            <Field label="Key" htmlFor="b2-credential">
              <div className="flex flex-wrap gap-2">
                <AppSelect id="b2-credential" disabled={busy} value={credential} options={[{ value: "", label: "Choose a key", disabled: true }, ...options]}
                  onValueChange={(value) => { if (value) setCredential(value); }} />
                {!adding && <Button type="button" variant="outline" onClick={() => setAdding(true)}><KeyRound size={14} />New key</Button>}
              </div>
            </Field>
          </div>
          <SwitchRow title="Copy new backups there" hint="The key needs list, read and write access. List and read are enough to restore." disabled={busy} checked={enabled} onChange={setEnabled} />
          {credentials.error && <Alert variant="destructive"><AlertDescription>{credentials.error.message}</AlertDescription></Alert>}
          {connectionResult?.draft === draft && <Alert variant={connectionResult.ok ? "default" : "destructive"}><AlertDescription>{connectionResult.message}</AlertDescription></Alert>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy || !credential}>{busy && <Loader size={14} className="spin" />}Save</Button>
            <Button type="button" variant="outline" disabled={busy || !credential} onClick={() => void test()}>Test</Button>
            {connection && <Button type="button" variant="ghost" disabled={busy} onClick={() => void disconnect()}>Disconnect</Button>}
          </div>
        </Stack>
      </fieldset>
    </form>
  </Stack>;
}
