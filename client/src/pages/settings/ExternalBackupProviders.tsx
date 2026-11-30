import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Cloud, KeyRound } from "lucide-react";
import { api } from "../../api/client";
import type { BackupDestination } from "../../api/types";
import { AppSelect } from "../../components/AppSelect";
import { useConfirm } from "../../components/ConfirmDialog";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { CheckRow, Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Stack } from "../../components/ui/stack";
import { Switch } from "../../components/ui/switch";
import { Hint, Prose } from "../../components/ui/text";
import { notify } from "../../lib/notify";
import { SecretInput } from "./BackupPassphrase";

export const B2_PROVIDER = "backblaze-b2";

export function ExternalBackupProviders() {
  const status = useQuery({ queryKey: ["backup", "scheduled"], queryFn: api.getScheduledBackups });
  return <section className="card">
    <div className="card-title"><Cloud size={14} />External backup providers</div>
    {status.error ? <Alert variant="destructive"><AlertDescription>{status.error.message}</AlertDescription></Alert>
      : status.data ? <BackblazeConnection connection={status.data.settings.b2} reload={status.refetch} /> : <Hint>Loading providers…</Hint>}
  </section>;
}

function BackblazeConnection({ connection, reload }: { connection: BackupDestination | null; reload: () => Promise<unknown> }) {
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
  const confirm = useConfirm();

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
    try {
      await api.updateBackupSchedule({ b2: { region: region.trim(), bucket: bucket.trim(), prefix: prefix.trim(), credentialId: Number(credential), enabled } });
      await reload();
      notify.success("Backblaze B2 connection saved.");
    } catch (error) { notify.error(error, "Could not save the connection"); }
    finally { setBusy(false); }
  }
  async function test() {
    setBusy(true);
    try { await api.testBackupDestination(B2_PROVIDER); notify.success("Backblaze B2 connection verified."); }
    catch (error) { notify.error(error, "Backblaze B2 connection test failed"); }
    finally { setBusy(false); }
  }
  async function disconnect() {
    if (!(await confirm({ title: "Disconnect Backblaze B2?", description: "This turns off remote uploads and removes the connection. Earlier backups and the saved credential remain available.", confirmLabel: "Disconnect", destructive: true }))) return;
    setBusy(true);
    try { await api.updateBackupSchedule({ b2: null }); setEnabled(false); await reload(); }
    catch (error) { notify.error(error, "Could not disconnect Backblaze B2"); }
    finally { setBusy(false); }
  }

  return <Stack gap={4}>
    <h3 className="text-sm font-semibold">Backblaze B2</h3>
    <Prose>Connect a private bucket to browse or restore its archives. Enable automatic uploads to send completed scheduled backups there. Manage offsite retention in the provider.</Prose>
    {adding && <form onSubmit={addCredential} className="rounded border border-[var(--border)] p-3">
      <Stack gap={3}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Credential name" htmlFor="b2-alias"><Input id="b2-alias" required pattern="[A-Za-z0-9_-]+" maxLength={64} value={alias} onChange={(event) => setAlias(event.target.value)} /></Field>
          <Field label="Application key ID" htmlFor="b2-id"><Input id="b2-id" required maxLength={256} value={keyId} onChange={(event) => setKeyId(event.target.value)} /></Field>
          <Field label="Application key" htmlFor="b2-secret"><SecretInput id="b2-secret" required value={secret} onChange={setSecret} autoComplete="new-password" /></Field>
        </div>
        <div className="flex gap-2">
          <Button type="submit" size="sm" disabled={busy}>Save credential</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => { setAdding(false); setKeyId(""); setSecret(""); }}>Cancel</Button>
        </div>
      </Stack>
    </form>}
    <form onSubmit={save}>
      <Stack gap={3}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Region" htmlFor="b2-region"><Input id="b2-region" required placeholder="us-west-004" value={region} onChange={(event) => setRegion(event.target.value)} /></Field>
          <Field label="Bucket" htmlFor="b2-bucket"><Input id="b2-bucket" required value={bucket} onChange={(event) => setBucket(event.target.value)} /></Field>
          <Field label="Object prefix (optional)" htmlFor="b2-prefix"><Input id="b2-prefix" value={prefix} onChange={(event) => setPrefix(event.target.value)} /></Field>
          <Field label="Backblaze B2 credential">
            <div className="flex flex-wrap gap-2">
              <AppSelect value={credential} options={[{ value: "", label: "Select credential", disabled: true }, ...options]}
                onValueChange={(value) => { if (value) setCredential(value); }} />
              {!adding && <Button type="button" variant="outline" size="sm" onClick={() => setAdding(true)}><KeyRound size={14} />New credential</Button>}
            </div>
          </Field>
        </div>
        <CheckRow title="Automatically upload scheduled backups" hint="Uploads require list, read and write access. A credential scoped to list and read is enough to restore."
          control={<Switch checked={enabled} onCheckedChange={setEnabled} aria-label="Automatically upload scheduled backups" />} />
        {credentials.error && <Alert variant="destructive"><AlertDescription>{credentials.error.message}</AlertDescription></Alert>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" disabled={busy || !credential}>Save connection</Button>
          {connection && <>
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void test()}>Test saved connection</Button>
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void disconnect()}>Disconnect</Button>
          </>}
        </div>
      </Stack>
    </form>
  </Stack>;
}
