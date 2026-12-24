import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Check, ChevronsUpDown, Link2, Server } from "lucide-react";
import type { PeerState } from "../../api/types";
import { PEER_STATE } from "../../lib/peerState";
import { usePeers } from "../../lib/usePeers";
import { cn } from "../../lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { HostPanel } from "./HostPanel";
import styles from "./Shell.module.scss";
import { useConnection, useCurrentPeer } from "./useShell";

const PEER_TONE: Record<PeerState, string> = {
  online: styles.dotOk, offline: styles.dotDown, unknown: styles.dotIdle,
  revoked: styles.dotWarn, "identity-mismatch": styles.dotWarn, "version-mismatch": styles.dotWarn,
};

/** This server and every paired one. The name of the server a page is about is always on screen. */
export function ServerSwitcher({ collapsed = false }: { collapsed?: boolean }) {
  const [open, setOpen] = useState(false);
  const { data } = usePeers();
  const connection = useConnection();
  const current = useCurrentPeer();
  const peers = data?.controlling.length ?? 0;
  const name = current?.name ?? data?.self.name ?? "This server";
  const dot = current ? PEER_TONE[current.status.state]
    : connection.tone === "ok" ? styles.dotOk : connection.tone === "warn" ? styles.dotWarn : styles.dotDown;
  const detail = current ? PEER_STATE[current.status.state]?.label ?? "Paired server"
    : connection.tone !== "ok" ? connection.label : peers > 0 ? `This server, ${peers} paired` : "This server";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className={cn(styles.server, current && styles.serverRemote)} aria-label={`Server: ${name}, ${detail}`} title={collapsed ? `${name}: ${detail}` : undefined}>
          <span className={styles.serverIcon}><Server size={17} /><span className={cn(styles.dot, dot)} /></span>
          <span className={styles.serverText}><strong>{name}</strong><small>{detail}</small></span>
          <ChevronsUpDown size={15} className={styles.serverMore} />
        </button>
      </PopoverTrigger>
      <PopoverContent side="bottom" align="start" className="w-80 p-2">
        <ServerList onNavigate={() => setOpen(false)} />
        <div className={styles.divider} />
        <HostPanel onNavigate={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

/** Also shown in the phone menu, where there is no sidebar to hold the switcher. */
export function ServerList({ onNavigate }: { onNavigate: () => void }) {
  const navigate = useNavigate();
  const { data } = usePeers();
  const connection = useConnection();
  const current = useCurrentPeer();
  const go = (to: string) => { onNavigate(); navigate(to); };
  return (
    <div className={styles.menuList}>
      <button type="button" className={styles.menuItem} aria-current={current ? undefined : "true"} onClick={() => (current ? go("/overview") : onNavigate())}>
        <span className={cn(styles.dot, connection.tone === "ok" ? styles.dotOk : connection.tone === "warn" ? styles.dotWarn : styles.dotDown)} />
        <span className={styles.menuLabel}>{data?.self.name ?? "This server"}<small>{connection.label}</small></span>
        {!current && <Check size={16} />}
      </button>
      {data?.controlling.map((peer) => {
        const alerts = peer.status.state === "online" ? peer.summary?.alerts.total ?? 0 : 0;
        return (
          <button type="button" key={peer.id} className={styles.menuItem} aria-current={current?.id === peer.id ? "true" : undefined} onClick={() => go(`/peers/${peer.id}`)}>
            <span className={cn(styles.dot, PEER_TONE[peer.status.state])} />
            <span className={styles.menuLabel}>{peer.name}<small>{PEER_STATE[peer.status.state]?.label}{alerts > 0 ? `, ${alerts} ${alerts === 1 ? "alert" : "alerts"}` : ""}</small></span>
            {current?.id === peer.id && <Check size={16} />}
          </button>
        );
      })}
      <Link to="/settings/servers" className={styles.menuItem} onClick={onNavigate}>
        <Link2 size={16} />
        <span className={styles.menuLabel}>{data?.controlling.length ? "Compare and pair servers" : "Pair another server"}</span>
      </Link>
    </div>
  );
}
