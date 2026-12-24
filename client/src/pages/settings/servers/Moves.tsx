import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../../api/client";
import type { MoveEndpoint, MoveRun, MoveRunState } from "../../../api/types";
import { MoveProgress, isEnded } from "../../../components/MoveProgress";
import { Button } from "../../../components/ui/button";
import { Panel } from "../../../components/ui/panel";
import { formatTimeAgo } from "../../../lib/format";
import { queryKeys } from "../../../lib/queryKeys";
import { usePeers } from "../../../lib/usePeers";
import { Group } from "../parts";
import parts from "../parts.module.scss";

const LABEL: Record<MoveRunState, { text: string; tone?: "ok" | "warn" | "bad" }> = {
  preparing: { text: "Preparing" },
  transferring: { text: "Copying" },
  importing: { text: "Checking the copy" },
  starting: { text: "Starting" },
  "certificate-review": { text: "Look at the certificate", tone: "warn" },
  "awaiting-confirmation": { text: "Waiting for you", tone: "warn" },
  committing: { text: "Removing the original" },
  done: { text: "Done", tone: "ok" },
  aborting: { text: "Undoing" },
  aborted: { text: "Cancelled" },
  failed: { text: "Failed and undone" },
  interrupted: { text: "Interrupted", tone: "bad" },
  "needs-attention": { text: "Needs you", tone: "bad" },
};

/** Projects moved between servers from here, newest first. */
export function Moves() {
  const { data: overview } = usePeers();
  const [open, setOpen] = useState<MoveRun | null>(null);
  const { data } = useQuery({
    queryKey: queryKeys.moves,
    queryFn: () => api.getMoves(),
    refetchInterval: (query) => (query.state.data?.moves.some((move) => !isEnded(move.state)) ? 3000 : 30_000),
  });
  const moves = data?.moves ?? [];
  if (moves.length === 0) return null;
  const nameOf = (ref: MoveEndpoint): string => ref.kind === "local" ? overview?.self.name ?? "This server" : overview?.controlling.find((peer) => peer.id === ref.peerId)?.name ?? `Server ${ref.peerId}`;
  const route = (move: MoveRun) => `${nameOf(move.source)} to ${nameOf(move.target)}`;
  return (
    <Group id="moves" title="Moved projects">
      <ul className={parts.list}>{moves.map((move) => (
        <li key={move.id} className={parts.row}>
          <span>{move.projectName}<span className={parts.tag} data-tone={LABEL[move.state].tone}>{LABEL[move.state].text}</span></span>
          <span>{route(move)}<small>{formatTimeAgo(move.updatedAt)}</small></span>
          <span className={parts.tools}><Button type="button" variant="outline" size="sm" aria-label={`Open the move of ${move.projectName}`} onClick={() => setOpen(move)}>{isEnded(move.state) ? "Details" : "Open"}</Button></span>
        </li>
      ))}</ul>
      {open && <Panel open size="wide" onOpenChange={() => setOpen(null)} title={`Move ${open.projectName}`} description={route(open)}>
        <MoveProgress moveId={open.id} sourceName={nameOf(open.source)} targetName={nameOf(open.target)} targetPeerId={open.target.kind === "peer" ? open.target.peerId : null} />
      </Panel>}
    </Group>
  );
}
