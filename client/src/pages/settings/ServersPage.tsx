import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { KeyRound, Loader, MoreHorizontal, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../../api/client";
import type { PeerController, PeerGrant, PeerState, PeerTarget, StatusSummary } from "../../api/types";
import { useConfirm } from "../../components/ConfirmDialog";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Menu, MenuItem, MenuSeparator } from "../../components/ui/menu";
import { Panel } from "../../components/ui/panel";
import { formatTimeAgo } from "../../lib/format";
import { notify } from "../../lib/notify";
import { PEER_STATE } from "../../lib/peerState";
import { queryKeys } from "../../lib/queryKeys";
import { usePeers } from "../../lib/usePeers";
import { Group } from "./parts";
import parts from "./parts.module.scss";
import { grantList } from "./servers/grants";
import { Moves } from "./servers/Moves";
import { ControlPanel, GrantPanel } from "./servers/PairPanels";

/** What a server last said about itself, in one line. */
function load(summary: StatusSummary | null | undefined, grants?: PeerGrant[]): string {
  if (!summary) return "No numbers yet";
  const said: string[] = [];
  const { host, projects } = summary;
  const percent = (label: string, value: number | null | undefined) => { if (value !== null && value !== undefined) said.push(`${label} ${value.toFixed(0)}%`); };
  if (host && (!grants || grants.includes("host:read"))) {
    percent("processor", host.cpuPercent);
    percent("memory", host.memPercent);
    percent("disk", host.diskUsedPct);
  }
  if (projects && (!grants || grants.includes("projects:read"))) {
    const wrong = projects.down + projects.problem;
    said.push(`${projects.ready} of ${projects.total} projects live${wrong ? `, ${wrong} with a problem` : ""}`);
  }
  if (summary.alerts.total) said.push(`${summary.alerts.total} ${summary.alerts.total === 1 ? "alert" : "alerts"}`);
  const text = said.join(" · ");
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "It shares no numbers with this server";
}

/** Settings > Paired servers: the servers you control from here, and the ones that control this one. */
export default function ServersPage() {
  const confirm = useConfirm();
  const [params, setParams] = useSearchParams();
  const { data, error, refetch } = usePeers();
  // This server's own numbers are collected on request, apart from the list the sidebar polls.
  const local = useQuery({ queryKey: queryKeys.localSummary, queryFn: () => api.getLocalSummary(), refetchInterval: 15_000, retry: false });
  const [busy, setBusy] = useState<number | null>(null);
  const [renaming, setRenaming] = useState(false);
  const pair = params.get("pair");
  const closePair = () => setParams({}, { replace: true });

  async function run(target: PeerTarget, failed: string, work: () => Promise<void>) {
    setBusy(target.id);
    try { await work(); }
    catch (failure) { notify.error(failure, failed); }
    finally { setBusy(null); void refetch(); }
  }
  const check = (target: PeerTarget) => run(target, `${target.name} does not answer`, async () => {
    const status = await api.refreshPeer(target.id);
    if (status.state !== "online") throw new Error(status.message ?? PEER_STATE[status.state as PeerState]?.label ?? status.state);
    notify.success(`${target.name} answers.`);
  });
  async function rotate(target: PeerTarget) {
    if (!(await confirm({ title: `Replace the key for ${target.name}?`, description: "The two servers agree on a new key. The old one stops working once the new one is used.", confirmLabel: "Replace" }))) return;
    await run(target, "The key may not have been replaced. Try again within the hour", async () => { await api.rotatePeerKey(target.id); notify.success("Key replaced."); });
  }
  async function remove(target: PeerTarget) {
    if (!(await confirm({ title: `Remove ${target.name}?`, description: "You no longer control it from here. Its projects keep running.", confirmLabel: "Remove", destructive: true }))) return;
    await run(target, "It was not removed", async () => {
      const { notified } = await api.removePeer(target.id);
      if (notified) notify.success(`${target.name} removed.`);
      else notify.error(new Error("It could not be reached. End this server's access over there as well."), `${target.name} removed here`);
    });
  }
  async function endAccess({ id, name }: PeerController) {
    if (!(await confirm({ title: `End access for ${name}?`, description: "It can no longer control this server. Make a new code to allow it again.", confirmLabel: "End access", destructive: true }))) return;
    try { await api.revokeController(id); notify.success(`${name} no longer has access.`); }
    catch (failure) { notify.error(failure, "Access was not ended"); }
    void refetch();
  }
  async function forget(id: number) {
    try { await api.forgetController(id); } catch (failure) { notify.error(failure, "It was not removed"); }
    void refetch();
  }

  if (!data) return <div className={parts.list}><p className={parts.empty} role={error ? "alert" : "status"}>{error ? <>{error.message} <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>Try again</Button></> : "Loading…"}</p></div>;
  return (
    <div className={parts.page}>
      <Group id="servers" title="Servers" description="Switch between them at the top of the sidebar." actions={<Button type="button" onClick={() => setParams({ pair: "control" })}><Plus size={15} />Add a server</Button>}>
        <ul className={parts.list}>
          <li className={parts.row}>
            <span>{data.self.name}<span className={parts.tag}>This server</span></span>
            <span>{local.isPending ? "Loading…" : load(local.data?.summary)}</span>
            <span className={parts.tools}><Button type="button" variant="ghost" size="icon" aria-label="Rename this server" title="Rename" onClick={() => setRenaming(true)}><Pencil size={15} /></Button></span>
          </li>
          {data.controlling.map((target) => {
            const state = PEER_STATE[target.status.state] ?? PEER_STATE.unknown;
            const online = target.status.state === "online";
            return (
              <li key={target.id} className={parts.row}>
                <span><Link to={`/peers/${target.id}`}>{target.name}</Link><span className={parts.tag} data-tone={online ? "ok" : state.variant === "destructive" ? "bad" : undefined}>{state.label}</span><small>{target.endpoint.replace(/^https:\/\//, "")}</small></span>
                <span>{load(target.summary, target.grants)}<small>{!online && target.lastSeenAt ? `Last seen ${formatTimeAgo(target.lastSeenAt)} · ` : ""}You may: {grantList(target.grants).toLowerCase()}</small></span>
                <span className={parts.tools}><Menu label={`Actions for ${target.name}`} trigger={<Button type="button" variant="ghost" size="icon" disabled={busy !== null} aria-label={`Actions for ${target.name}`}>{busy === target.id ? <Loader size={16} className="spin" /> : <MoreHorizontal size={17} />}</Button>}>
                  <MenuItem onSelect={() => void check(target)}><RefreshCw size={15} />Check now</MenuItem>
                  <MenuItem onSelect={() => void rotate(target)}><KeyRound size={15} />Replace key</MenuItem>
                  <MenuSeparator />
                  <MenuItem danger onSelect={() => void remove(target)}><Trash2 size={15} />Remove</MenuItem>
                </Menu></span>
                {target.status.message && !online && <p className={parts.note}>{target.status.message}</p>}
              </li>
            );
          })}
        </ul>
      </Group>
      <Moves />
      <Group id="controllers" title="Who controls this server" actions={<Button type="button" variant="outline" onClick={() => setParams({ pair: "grant" })}>Give access</Button>}>
        <ul className={parts.list}>
          {data.controlledBy.length === 0 && <li className={parts.empty}>No other server has access.</li>}
          {data.controlledBy.map((controller) => (
            <li key={controller.id} className={parts.row}>
              <span>{controller.name}{controller.revokedAt && <span className={parts.tag}>Access ended</span>}</span>
              <span>It may: {grantList(controller.grants).toLowerCase()}<small>{controller.lastUsedAt ? `Used ${formatTimeAgo(controller.lastUsedAt)}` : "Never used"}</small></span>
              <span className={parts.tools}>{controller.revokedAt ? <Button type="button" variant="ghost" size="sm" onClick={() => void forget(controller.id)}>Remove from list</Button> : <Button type="button" variant="outline" size="sm" aria-label={`End access for ${controller.name}`} onClick={() => void endAccess(controller)}>End access</Button>}</span>
            </li>
          ))}
        </ul>
      </Group>
      {pair === "control" && <ControlPanel onClose={closePair} onPaired={() => void refetch()} />}
      {pair === "grant" && <GrantPanel overview={data} onClose={closePair} />}
      {renaming && <RenamePanel current={data.self.name} onClose={() => setRenaming(false)} onSaved={() => void refetch()} />}
    </div>
  );
}

function RenamePanel({ current, onClose, onSaved }: { current: string; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try { await api.renameSelf(name.trim()); onSaved(); onClose(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "The name was not changed."); setBusy(false); }
  }
  return (
    <Panel open onOpenChange={(open) => { if (!open && !busy) onClose(); }} title="Rename this server" footer={<div className={parts.footer}><Button type="submit" form="rename-server" disabled={busy || !name.trim() || name.trim() === current}>{busy && <Loader size={14} className="spin" />}Rename</Button></div>}>
      <form id="rename-server" onSubmit={(event) => void save(event)}><Field label="Name" htmlFor="server-name" hint="Paired servers show it within a minute." error={error || undefined}><Input id="server-name" value={name} maxLength={80} onChange={(event) => setName(event.target.value)} /></Field></form>
    </Panel>
  );
}
