import { useState } from "react";
import { useUnsavedChanges } from "../../components/UnsavedChanges";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api, ApiError } from "../../api/client";
import { AppSelect } from "../../components/AppSelect";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Field, CheckRow } from "../../components/ui/field";
import { Stack } from "../../components/ui/stack";
import { Switch } from "../../components/ui/switch";
import { Hint } from "../../components/ui/text";
import { hostingerSettingsKey, useHostingerSettings } from "../../hooks/useHostingerSettings";
import type { HostingerConfiguration, HostingerSettings } from "../../api/domainManagement";
import { notify } from "../../lib/notify";

export default function HostingerSection() {
  const query = useHostingerSettings();
  const queries = useQueryClient();
  if (query.error && !query.data) return <Alert variant="destructive"><AlertDescription>{query.error.message}</AlertDescription></Alert>;
  if (!query.data) return <Hint>Loading Hostinger settings…</Hint>;

  async function storeSettings(settings: HostingerSettings) {
    await queries.cancelQueries({ queryKey: hostingerSettingsKey });
    queries.setQueryData<HostingerSettings>(hostingerSettingsKey, (current) =>
      current && current.revision > settings.revision ? current : settings);
  }

  return <HostingerPanel settings={query.data} reload={query.refetch} onSaved={storeSettings} />;
}

function HostingerPanel({ settings, reload, onSaved }: {
  settings: HostingerSettings;
  reload: () => Promise<unknown>;
  onSaved: (settings: HostingerSettings) => Promise<void>;
}) {
  const [draft, setDraft] = useState<HostingerConfiguration | null>(null);
  const [busy, setBusy] = useState(false);
  const { enabled, credentialId, vpsId, revision } = draft ?? settings;
  const stale = revision !== settings.revision;
  useUnsavedChanges(enabled !== settings.enabled || credentialId !== settings.credentialId || vpsId !== settings.vpsId);
  const vps = String(vpsId ?? "");
  const credentials = useQuery({ queryKey: ["credentials"], queryFn: api.listCredentials });
  const servers = useQuery({
    queryKey: ["hostinger-vps", credentialId],
    queryFn: credentialId === null ? skipToken : () => api.listHostingerVps(credentialId),
    enabled: false,
    retry: false,
  });
  const apiKeys = (credentials.data ?? []).filter((credential) => credential.type === "hostinger");
  const vpsOptions = (servers.data?.servers ?? []).map(({ id, hostname }) => ({
    value: String(id), label: hostname ? `${hostname} (${id})` : `VPS ${id}`,
  }));
  if (vps && !vpsOptions.some(({ value }) => value === vps)) {
    vpsOptions.unshift({ value: vps, label: servers.data ? `VPS ${vps} (unavailable)` : `VPS ${vps}` });
  }
  function edit(changes: Partial<Omit<HostingerConfiguration, "revision">>) {
    setDraft({ enabled, credentialId, vpsId, revision, ...changes });
  }

  async function save() {
    if (!draft || stale || busy) return;
    await run(async () => {
      try {
        const saved = await api.saveHostinger(draft);
        await onSaved(saved);
        setDraft(null);
        notify.success("Hostinger integration saved.");
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) await reload();
        throw error;
      }
    });
  }

  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    try { await work(); }
    catch (error) { notify.error(error, "Hostinger"); }
    finally { setBusy(false); }
  }

  return <section className="card mb-0!">
    <div className="card-title">Hostinger integration <Badge variant="outline">{settings.enabled ? "Enabled" : "Disabled"}</Badge></div>
    <form onSubmit={(event) => {
      event.preventDefault();
      void save();
    }}>
      <Stack gap={3}>
        {stale && <Alert variant="destructive"><AlertDescription>Hostinger settings changed while you were editing.</AlertDescription></Alert>}
        <CheckRow control={<Switch aria-label="Enable Hostinger integration" checked={enabled} onCheckedChange={(enabled) => edit({ enabled })} disabled={busy || stale} />} title="Enable Hostinger integration" />
        <div className="form-fields">
          <Field label="API token" htmlFor="hostinger-token" error={credentials.error?.message}
            hint={<>
              {apiKeys.length === 0 && !credentials.isPending && <span>Save a Hostinger API token in Credentials. </span>}
              <Link className="ext-link" to="/settings/credentials">Open credential vault</Link>
            </>}>
            <AppSelect id="hostinger-token" disabled={busy || stale || credentials.isPending} value={String(credentialId ?? "")}
              options={[
                { value: "", label: "Select a saved Hostinger token" },
                ...apiKeys.map(({ id, alias }) => ({ value: String(id), label: alias })),
              ]}
              onValueChange={(value) => {
                const id = value ? Number(value) : null;
                edit({ credentialId: id, vpsId: id === settings.credentialId ? settings.vpsId : null });
              }} />
          </Field>
          <Field label="VPS" htmlFor="hostinger-vps" optional error={servers.error?.message}
            hint={servers.data?.servers.length === 0 ? "Hostinger returned no VPS instances." : "Select a VPS to monitor monthly traffic."}>
            <div className="form-actions">
              <AppSelect id="hostinger-vps" disabled={busy || stale || credentialId === null} value={vps}
                options={[{ value: "", label: "No VPS selected" }, ...vpsOptions]}
                onValueChange={(value) => edit({ vpsId: value ? Number(value) : null })} />
              <Button type="button" variant="outline" disabled={busy || stale || credentialId === null || servers.isFetching}
                onClick={() => void servers.refetch()}>{servers.isFetching ? "Loading VPS list…" : servers.isFetched ? "Refresh VPS list" : "Fetch VPS list"}</Button>
            </div>
          </Field>
        </div>
        <div className="form-actions">
          <Button type="submit" disabled={busy || stale || !draft || (enabled && credentialId === null)}>Save integration</Button>
          {stale && <Button type="button" variant="outline" onClick={() => setDraft(null)}>Load current settings</Button>}
          {settings.enabled && settings.vpsId !== null && (
            <Button asChild variant="outline"><Link to="/host/hardware?view=vps-traffic">View VPS traffic quota</Link></Button>
          )}
        </div>
      </Stack>
    </form>
  </section>;
}
