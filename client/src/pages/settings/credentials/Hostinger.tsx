import { useState } from "react";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import { api, ApiError } from "../../../api/client";
import type { HostingerConfiguration, HostingerSettings } from "../../../api/domainManagement";
import { AppSelect } from "../../../components/AppSelect";
import { SaveBar } from "../../../components/SaveBar";
import { Button } from "../../../components/ui/button";
import { Field } from "../../../components/ui/field";
import { useUnsavedChanges } from "../../../components/UnsavedChanges";
import { hostingerSettingsKey, useHostingerSettings } from "../../../hooks/useHostingerSettings";
import { notify } from "../../../lib/notify";
import settingsStyles from "../../project/settings/Settings.module.scss";
import { SwitchRow } from "../../project/settings/parts";
import { Group } from "../parts";
import parts from "../parts.module.scss";

/** The Hostinger account: which token to use and which VPS this server is. */
export function Hostinger() {
  const query = useHostingerSettings();
  return (
    <Group id="hostinger" title="Hostinger" description="Shows domains you registered there, edits their DNS and watches the VPS traffic allowance.">
      {query.data ? <Form settings={query.data} reload={query.refetch} /> : <div className={parts.list}><p className={parts.empty}>{query.error?.message ?? "Loading…"}</p></div>}
    </Group>
  );
}

function Form({ settings, reload }: { settings: HostingerSettings; reload: () => Promise<unknown> }) {
  const cache = useQueryClient();
  const [draft, setDraft] = useState<HostingerConfiguration | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const { enabled, credentialId, vpsId, revision } = draft ?? settings;
  const stale = revision !== settings.revision;
  const changed = enabled !== settings.enabled || credentialId !== settings.credentialId || vpsId !== settings.vpsId;
  useUnsavedChanges(changed);
  const credentials = useQuery({ queryKey: ["credentials"], queryFn: api.listCredentials });
  // Asks Hostinger, so only once somebody wants the list.
  const servers = useQuery({ queryKey: ["hostinger-vps", credentialId], queryFn: credentialId === null ? skipToken : () => api.listHostingerVps(credentialId), enabled: false, retry: false });
  const tokens = (credentials.data ?? []).filter(({ type }) => type === "hostinger");
  const vps = String(vpsId ?? "");
  const options = (servers.data?.servers ?? []).map(({ id, hostname }) => ({ value: String(id), label: hostname ? `${hostname} (${id})` : `VPS ${id}` }));
  if (vps && !options.some(({ value }) => value === vps)) options.unshift({ value: vps, label: servers.data ? `VPS ${vps} (no longer listed)` : `VPS ${vps}` });
  const off = saving || stale;
  const edit = (next: Partial<Omit<HostingerConfiguration, "revision">>) => setDraft({ enabled, credentialId, vpsId, revision, ...next });

  async function save() {
    if (!draft) return;
    setSaving(true);
    setError("");
    try {
      const saved = await api.saveHostinger(draft);
      await cache.cancelQueries({ queryKey: hostingerSettingsKey });
      cache.setQueryData<HostingerSettings>(hostingerSettingsKey, (current) => current && current.revision > saved.revision ? current : saved);
      setDraft(null);
      notify.success("Saved.");
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409) await reload();
      setError(failure instanceof Error ? failure.message : "It was not saved.");
    } finally { setSaving(false); }
  }
  return (
    <div className={settingsStyles.card}>
      <SwitchRow title="Use Hostinger" hint={settings.enabled && settings.vpsId !== null ? <Link className="ext-link" to="/server/health?view=vps-traffic">See the traffic used</Link> : undefined} checked={enabled} disabled={off} onChange={(on) => edit({ enabled: on })} />
      {enabled && <div className={settingsStyles.fields}>
        <Field label="API token" htmlFor="hostinger-token" error={credentials.error?.message} hint={tokens.length === 0 && !credentials.isPending ? <Link className="ext-link" to="/settings/credentials?add=hostinger">Add a Hostinger token</Link> : undefined}>
          <AppSelect id="hostinger-token" disabled={off || credentials.isPending} value={String(credentialId ?? "")} options={[{ value: "", label: "Choose a token" }, ...tokens.map(({ id, alias }) => ({ value: String(id), label: alias }))]}
            onValueChange={(value) => { const id = value ? Number(value) : null; edit({ credentialId: id, vpsId: id === settings.credentialId ? settings.vpsId : null }); }} />
        </Field>
        <Field label="This server's VPS" htmlFor="hostinger-vps" optional error={servers.error?.message} hint={servers.data?.servers.length === 0 ? "Hostinger lists no VPS for this token." : "Needed to watch its monthly traffic."}>
          <div className="flex gap-2"><div className="min-w-0 flex-1"><AppSelect id="hostinger-vps" disabled={off || credentialId === null} value={vps} options={[{ value: "", label: "None" }, ...options]} onValueChange={(value) => edit({ vpsId: value ? Number(value) : null })} /></div>
            <Button type="button" variant="outline" size="icon" aria-label="Get the list from Hostinger" title="Get the list from Hostinger" disabled={off || credentialId === null || servers.isFetching} onClick={() => void servers.refetch()}>{servers.isFetching ? <Loader size={15} className="spin" /> : <RefreshCw size={15} />}</Button></div>
        </Field>
      </div>}
      <SaveBar shown={changed} saving={saving} disabled={stale || (enabled && credentialId === null)} error={stale ? "Somebody else changed this. Discard to see the current settings." : error || (enabled && credentialId === null ? "Choose a token first." : undefined)} onSave={() => void save()} onDiscard={() => { setDraft(null); setError(""); }} />
    </div>
  );
}
