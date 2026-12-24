import { useCallback, useEffect, useRef, useState } from "react";
import { Copy, KeyRound, Loader, Plug, Plus, Radio, ShieldAlert } from "lucide-react";
import { api } from "../../api/client";
import type { ApiToken, StatusStreamInfo } from "../../api/types";
import { ApiTokenRow, NewApiTokenNotice, copyText } from "../../components/ApiTokenRow";
import { AppSelect } from "../../components/AppSelect";
import { useConfirm } from "../../components/ConfirmDialog";
import { Disclosure } from "../../components/Disclosure";
import { TimeAgo } from "../../components/TimeAgo";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { CheckRow, Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Stack } from "../../components/ui/stack";
import { Switch } from "../../components/ui/switch";
import { Hint, Prose } from "../../components/ui/text";
import { useSystemSelector } from "../../context/SystemContext";
import { notify } from "../../lib/notify";

const EXPIRY_OPTIONS = [
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "365", label: "1 year" },
];
const ALL_PROJECTS = "";

const sameGroups = (a: (string | null)[], b: (string | null)[]): boolean => a.length === b.length && a.every((value, index) => value === b[index]);

const adapterExample = (endpoint: string) => `import WebSocket from "ws";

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

/** Settings > API, MCP and live status: turn the secured status WebSocket on, make tokens for the adapters that read it, and see who is connected. */
export default function LiveStatusSection() {
  const confirm = useConfirm();
  const [info, setInfo] = useState<StatusStreamInfo | null>(null);
  const [tokens, setTokens] = useState<ApiToken[] | null>(null);
  const [streamFailed, setStreamFailed] = useState(false);
  const [tokensFailed, setTokensFailed] = useState(false);
  const streamRequest = useRef(0);
  const tokenRequest = useRef(0);
  const [toggling, setToggling] = useState(false);
  const [name, setName] = useState("");
  const [expiry, setExpiry] = useState("90");
  const [group, setGroup] = useState(ALL_PROJECTS);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<{ token: string; name: string } | null>(null);
  const groupNames = useSystemSelector((snap) => (snap.projects ?? []).map((project) => project.groupName), sameGroups);
  const groups = [...new Set(groupNames.filter((groupName): groupName is string => !!groupName))].sort((a, b) => a.localeCompare(b));

  const load = useCallback(async () => {
    const streamId = ++streamRequest.current;
    const tokenId = ++tokenRequest.current;
    await Promise.allSettled([
      api.getStatusStream().then((next) => {
        if (streamId !== streamRequest.current) return;
        setInfo(next);
        setStreamFailed(false);
      }, () => { if (streamId === streamRequest.current) setStreamFailed(true); }),
      api.listApiTokens().then((all) => {
        if (tokenId !== tokenRequest.current) return;
        setTokens(all.filter((token) => token.scopes.includes("status")));
        setTokensFailed(false);
      }, () => { if (tokenId === tokenRequest.current) setTokensFailed(true); }),
    ]);
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => { void load(); }, 10_000);
    return () => window.clearInterval(timer);
  }, [load]);

  async function toggle(enabled: boolean) {
    if (!enabled) {
      const ok = await confirm({
        title: "Turn the live status stream off?",
        description: "Connected adapters will disconnect. Their tokens will work again when you turn the stream back on.",
        confirmLabel: "Turn off",
        destructive: true,
      });
      if (!ok) return;
    }
    setToggling(true);
    try {
      const next = await api.setStatusStream(enabled);
      streamRequest.current += 1;
      setInfo(next);
      setStreamFailed(false);
    } catch (err) {
      notify.error(err, "Couldn't change the live status stream");
    } finally {
      setToggling(false);
    }
  }

  async function create(event: React.FormEvent) {
    event.preventDefault();
    setCreating(true);
    try {
      const result = await api.createApiToken(name.trim(), Number(expiry), "status", group === ALL_PROJECTS ? null : group);
      setCreated({ token: result.token, name: result.record.name });
      setName("");
      void load();
    } catch (err) {
      notify.error(err, "Couldn't create the token");
    } finally {
      setCreating(false);
    }
  }

  async function revoke(token: ApiToken) {
    const ok = await confirm({
      title: `Revoke "${token.name}"?`,
      description: `An adapter using this token is disconnected within about ${info?.limits.revalidateSeconds ?? 30} seconds and cannot reconnect. This can't be undone.`,
      confirmLabel: "Revoke",
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.revokeApiToken(token.id);
      notify.success("Token revoked.");
      void load();
    } catch (err) {
      notify.error(err, "Couldn't revoke the token");
    }
  }

  const secure = window.location.protocol === "https:";
  const endpoint = info ? `${secure ? "wss" : "ws"}://${window.location.host}${info.path}` : "";

  if (!info) return streamFailed
    ? <div className="form-actions"><Hint>Couldn't load the stream settings.</Hint><Button type="button" size="sm" variant="outline" onClick={() => void load()}>Retry</Button></div>
    : <Hint role="status">Loading stream settings…</Hint>;

  return (
    <Stack gap={4}>
      <div className="card mb-0!">
        <div className="card-title"><Radio size={13} />Stream and endpoint</div>
        <Stack gap={4}>
          <Prose>Send host metrics, project health and traffic, running actions, and active alerts to an adapter you run.</Prose>
          {streamFailed && <div className="form-actions"><Hint>Showing the last known stream status.</Hint><Button type="button" size="sm" variant="outline" onClick={() => void load()}>Retry</Button></div>}
          <CheckRow
            control={<Switch checked={info.enabled} disabled={toggling} onCheckedChange={(value) => void toggle(value)} />}
            title="Enable live status stream"
            hint={info.enabled ? "Adapters with a live status token can connect." : "Turn on the stream to make its WebSocket endpoint available."}
          />
          {info.enabled && (
            <Field label="WebSocket endpoint" htmlFor="live-status-endpoint" hint={`The stream identifies this instance as ${info.instance}.`}>
              <div className="flex max-w-xl gap-2">
                <Input id="live-status-endpoint" readOnly value={endpoint} className="font-mono text-xs" />
                <Button type="button" variant="outline" onClick={() => void copyText(endpoint, "Address")}><Copy size={13} />Copy</Button>
              </div>
            </Field>
          )}
          {info.enabled && !secure && (
            <Alert variant="destructive">
              <ShieldAlert size={14} />
              <AlertDescription>
                Remote adapters require a dashboard hostname served over HTTPS. Plain HTTP works for loopback connections.
              </AlertDescription>
            </Alert>
          )}
        </Stack>
      </div>

      <div className="card mb-0!">
        <div className="card-title"><Plug size={13} />Connect an adapter</div>
        <Stack gap={4}>
          <Prose>Create a dedicated token below. Set it as <code>STACKPORT_STATUS_TOKEN</code> for your adapter and send it in the Authorization header. On reconnect, use the same endpoint and a valid token.</Prose>
          <Disclosure title="Node.js example and protocol">
            <Stack gap={3}>
              <pre className="output-block whitespace-pre-wrap wrap-anywhere text-xs">{adapterExample(endpoint)}</pre>
              <Hint>The stream sends one JSON message per frame with a protocol version (<code>v</code>) and, after hello, a rising sequence number (<code>seq</code>). Compare alert IDs across messages to see what appeared or cleared.</Hint>
              <ul className="grid list-disc gap-1.5 pl-5 text-xs text-[var(--dim)]">
                <li>Use a server-side WebSocket client. Stackport rejects browser origins and closes the connection if the adapter sends data.</li>
                <li>Revoked or expired tokens disconnect within about {info.limits.revalidateSeconds} seconds. {info.limits.maxFailuresPerAddress} failed attempts lock an address out for {info.limits.lockoutMinutes} minutes.</li>
                <li>Stackport sends a heartbeat every {info.limits.heartbeatSeconds} seconds with the age of the current data.</li>
              </ul>
            </Stack>
          </Disclosure>
          <Disclosure title="Private MQTT bridge">
            <Stack gap={3}>
              <Hint>Set <code>SP_WS_URL</code> to the dashboard endpoint and resolve its hostname to the private Nginx endpoint from the bridge.</Hint>
              <Hint>Use the broker's TLS hostname and trusted CA. Limit the bridge's publish access to its <code>stackport/&lt;instance&gt;/#</code> topics.</Hint>
            </Stack>
          </Disclosure>
        </Stack>
      </div>

      {info.enabled && (
        <div className="card mb-0!">
          <div className="card-title">Connected adapters<span className="ml-2 font-normal normal-case">{info.connections.length} of {info.limits.maxConnections}</span></div>
          {info.connections.length === 0 ? (
            <Hint>No adapters are connected. Each token allows up to {info.limits.maxConnectionsPerToken} connections.</Hint>
          ) : (
            <ul>
              {info.connections.map((connection, index) => (
                <li key={`${connection.tokenName}-${connection.since}-${index}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border py-2.5 text-[13px] last:border-b-0">
                  <span className="min-w-0 font-medium wrap-anywhere">{connection.tokenName}</span>
                  <span className="mono">{connection.address}</span>
                  {connection.group && <Badge variant="outline">group {connection.group}</Badge>}
                  <span className="text-xs text-[var(--dim)]">connected <TimeAgo ts={connection.since} /></span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="card mb-0!">
        <div className="card-title"><KeyRound size={13} />Tokens for adapters</div>
        <Stack gap={4}>
          <Hint>
            Live status tokens grant read access to this stream. A token scoped to a group receives that group's projects, actions and alerts. Host metrics require instance-wide access.
          </Hint>

          {created && <NewApiTokenNotice token={created} onDone={() => { setCreated(null); document.getElementById("live-status-token-name")?.focus(); }} />}

          <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => void create(event)}>
            <Field label="Name" htmlFor="live-status-token-name" className="flex-1 basis-60">
              <Input id="live-status-token-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. mqtt bridge" maxLength={80} required />
            </Field>
            <Field label="Stream scope" htmlFor="live-status-token-group">
              <AppSelect id="live-status-token-group" value={group} onValueChange={setGroup} options={[{ value: ALL_PROJECTS, label: "Instance-wide" }, ...groups.map((groupName) => ({ value: groupName, label: `Group: ${groupName}` }))]} />
            </Field>
            <Field label="Expires" htmlFor="live-status-token-expiry">
              <AppSelect id="live-status-token-expiry" value={expiry} onValueChange={setExpiry} options={EXPIRY_OPTIONS} />
            </Field>
            <Button type="submit" disabled={creating || !!created || !name.trim()}>
              {creating ? <Loader size={13} className="spin" /> : <Plus size={13} />}
              Create token
            </Button>
          </form>

          {tokensFailed ? <div className="form-actions"><Hint>Couldn't load adapter tokens.</Hint><Button type="button" size="sm" variant="outline" onClick={() => void load()}>Retry</Button></div>
            : tokens === null ? <Hint>Loading adapter tokens…</Hint>
            : tokens.length === 0 ? <Hint>No live status tokens yet.</Hint> : (
            <ul>{tokens.map((token) => <ApiTokenRow key={token.id} token={token} access={token.projectGroup ? `Live status: group "${token.projectGroup}"` : "Live status: everything"} onRevoke={(t) => void revoke(t)} />)}</ul>
          )}
        </Stack>
      </div>

    </Stack>
  );
}
