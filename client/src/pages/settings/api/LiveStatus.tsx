import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Plus } from "lucide-react";
import { api } from "../../../api/client";
import { useConfirm } from "../../../components/ConfirmDialog";
import { Button } from "../../../components/ui/button";
import { Field } from "../../../components/ui/field";
import { Input } from "../../../components/ui/input";
import { Panel } from "../../../components/ui/panel";
import { copyText } from "../../../lib/copy";
import { formatTimeAgo } from "../../../lib/format";
import { notify } from "../../../lib/notify";
import settings from "../../project/settings/Settings.module.scss";
import { SwitchRow } from "../../project/settings/parts";
import { Group } from "../parts";
import parts from "../parts.module.scss";

const STREAM_KEY = ["status-stream"];
const example = (endpoint: string) => `import WebSocket from "ws";

const ws = new WebSocket(${JSON.stringify(endpoint)}, {
  headers: { Authorization: \`Bearer \${process.env.STACKPORT_STATUS_TOKEN}\` },
});

ws.on("message", (raw) => {
  const message = JSON.parse(String(raw));
  // hello      who this is and which sections to expect
  // snapshot   everything, once, right after hello
  // update     one section ("host", "projects", "actions", "alerts") whenever it changes
  // heartbeat  includes the age of the current data
});`;

/** A WebSocket other programs can read this server's state from, and who is reading it now. */
export function LiveStatus({ onNewToken }: { onNewToken: () => void }) {
  const confirm = useConfirm();
  const cache = useQueryClient();
  const { data: info, error } = useQuery({ queryKey: STREAM_KEY, queryFn: api.getStatusStream, refetchInterval: 10_000 });
  const [busy, setBusy] = useState(false);
  const [help, setHelp] = useState(false);

  async function toggle(enabled: boolean) {
    if (!enabled && info?.connections.length && !(await confirm({ title: "Turn live status off?", description: "Programs reading it are disconnected. Their tokens work again when you turn it back on.", confirmLabel: "Turn off", destructive: true }))) return;
    setBusy(true);
    try { await cache.cancelQueries({ queryKey: STREAM_KEY }); cache.setQueryData(STREAM_KEY, await api.setStatusStream(enabled)); }
    catch (failure) { notify.error(failure, "Live status did not change"); }
    finally { setBusy(false); }
  }
  const secure = window.location.protocol === "https:";
  const endpoint = info ? `${secure ? "wss" : "ws"}://${window.location.host}${info.path}` : "";
  return (
    <Group id="live" views={["live"]} title="Live status" description="For a dashboard, a home automation system or your own program."
      actions={info?.enabled && <><Button type="button" variant="outline" onClick={() => setHelp(true)}>How to connect</Button><Button type="button" variant="outline" onClick={onNewToken}><Plus size={15} />New token</Button></>}>
      {!info ? <div className={parts.list}><p className={parts.empty}>{error?.message ?? "Loading…"}</p></div> : <>
        <div className={settings.card}>
          <SwitchRow title="Offer live status" hint="Server load, projects, running deploys and alerts, to programs with a live status token." checked={info.enabled} disabled={busy} onChange={(on) => void toggle(on)} />
          {info.enabled && <Field className="max-w-xl" label="Address" htmlFor="live-endpoint" error={secure ? undefined : "Programs on other machines need Stackport to have an HTTPS address."}>
            <div className="flex gap-2"><Input id="live-endpoint" readOnly value={endpoint} className="font-mono text-sm" /><Button type="button" variant="outline" size="icon" aria-label="Copy the address" title="Copy" onClick={() => void copyText(endpoint, "Address")}><Copy size={15} /></Button></div>
          </Field>}
        </div>
        {info.enabled && <ul className={parts.list}>
          {info.connections.length === 0 && <li className={parts.empty}>Nothing is reading it right now.</li>}
          {info.connections.map((connection, index) => <li key={`${connection.tokenName}-${connection.since}-${index}`} className={parts.row}><span>{connection.tokenName}</span><span>{connection.address}{connection.group && ` · only ${connection.group}`} · since {formatTimeAgo(connection.since)}</span></li>)}
        </ul>}
        <Panel open={help} onOpenChange={setHelp} size="wide" title="Read live status from a program" description="Send a live status token in the Authorization header.">
          <div className="grid gap-4">
            <pre className={parts.snippet}>{example(endpoint)}</pre>
            <div><Button type="button" variant="outline" onClick={() => void copyText(example(endpoint), "Example")}><Copy size={14} />Copy</Button></div>
            <ul className="grid list-disc gap-2 pl-5 text-sm text-[var(--dim)]">
              <li>Each message is one JSON object with a version (<code>v</code>) and, after hello, a rising number (<code>seq</code>). Compare alert ids to see what appeared or cleared.</li>
              <li>This server calls itself <code>{info.instance}</code>.</li>
              <li>A heartbeat arrives every {info.limits.heartbeatSeconds} seconds and says how old the data is.</li>
              <li>Web pages cannot connect, only programs. The connection closes if the program sends anything.</li>
              <li>Up to {info.limits.maxConnections} connections, {info.limits.maxConnectionsPerToken} per token. A revoked token is cut off within {info.limits.revalidateSeconds} seconds.</li>
              <li>{info.limits.maxFailuresPerAddress} failed attempts block an address for {info.limits.lockoutMinutes} minutes.</li>
              <li>For the MQTT bridge, set <code>SP_WS_URL</code> to the address above.</li>
            </ul>
          </div>
        </Panel>
      </>}
    </Group>
  );
}
