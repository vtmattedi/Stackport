import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Background, Controls, ReactFlow, ReactFlowProvider, useReactFlow, type Viewport } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { AlertCircle, ChevronRight, Loader } from "lucide-react";
import { api } from "../../../api/client";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Hint } from "../../../components/ui/text";
import { queryKeys } from "../../../lib/queryKeys";
import { usePeers } from "../../../lib/usePeers";
import { DetailPanel } from "./DetailPanel";
import { layoutServer, type CardNode } from "./layout";
import { searchMatches, type Selection } from "./model";
import { nodeTypes } from "./nodes";
import { layoutServers } from "./servers";
import { edgeTypes } from "./Wire";
import styles from "./NetworkMap.module.scss";

type Level = "servers" | "server";

/** How far past the whole-picture zoom a person has to scroll to change level. */
const OUT_TO_SERVERS = 0.7;
const INTO_SERVER = 1.35;

function Canvas() {
  const topologyQuery = useQuery({ queryKey: ["system", "topology"], queryFn: () => api.getTopology(), refetchInterval: 30_000, retry: false });
  const peers = usePeers().data;
  const local = useQuery({ queryKey: queryKeys.localSummary, queryFn: () => api.getLocalSummary(), refetchInterval: 30_000, retry: false });
  const flow = useReactFlow<CardNode>();

  const [chosenLevel, setLevel] = useState<Level>("server");
  const [selection, setSelection] = useState<Selection | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [warningsOnly, setWarningsOnly] = useState(false);
  /** The zoom at which the whole level fits; changing level is measured against it. */
  const fitZoom = useRef<number | null>(null);

  const topology = topologyQuery.data;
  const controlled = peers?.controlling ?? [];
  // The level above this server exists only once another server is paired.
  const paired = controlled.length > 0;
  const level: Level = paired ? chosenLevel : "server";
  const serverName = peers?.self.name ?? "This server";
  const network = selection?.type === "network" ? selection.name : null;

  const graph = useMemo(() => {
    if (level === "servers") return layoutServers(serverName, local.data?.summary ?? null, peers?.controlling ?? []);
    if (!topology) return { nodes: [], edges: [] };
    return layoutServer(topology, { matches: searchMatches(topology, query), network, warningsOnly });
  }, [level, serverName, local.data, peers, topology, query, network, warningsOnly]);

  const fitAll = useCallback(async () => {
    fitZoom.current = null;
    await flow.fitView({ padding: 0.08, duration: 250, maxZoom: 1 });
    fitZoom.current = flow.getZoom();
  }, [flow]);

  // Fit when a level first has something to show. A refresh must not move the view the person chose.
  const ready = graph.nodes.length > 0;
  useEffect(() => {
    if (!ready) return;
    const frame = window.requestAnimationFrame(() => void fitAll());
    return () => window.cancelAnimationFrame(frame);
  }, [level, ready, fitAll]);

  function goTo(next: Level) {
    fitZoom.current = null;
    setLevel(next);
    setSelection(null);
    setFocus(null);
  }

  /** `event` is null for moves the code made (fitting, flying into a box): only a person's zoom changes level. */
  function onMoveEnd(event: unknown, viewport: Viewport) {
    if (!event || fitZoom.current === null) return;
    if (paired && level === "server" && viewport.zoom < fitZoom.current * OUT_TO_SERVERS) goTo("servers");
    else if (level === "servers" && viewport.zoom > fitZoom.current * INTO_SERVER) goTo("server");
  }

  function onNodeClick(_: unknown, node: CardNode) {
    if (node.id === "self") { goTo("server"); return; }
    const next = node.data.selection;
    setSelection(next);
    if (next.type === "group" || node.type === "cluster") {
      setFocus(next.type === "group" ? next.key : node.data.title);
      // Two frames: the side panel opens first and narrows the canvas, and the box has to fit what is left.
      window.requestAnimationFrame(() => window.requestAnimationFrame(() =>
        void flow.fitView({ nodes: [{ id: node.id }], padding: 0.15, duration: 400, maxZoom: 1.4 })));
    }
  }

  if (topologyQuery.error && !topology) return <Alert variant="destructive"><AlertCircle size={14} /><AlertDescription>{topologyQuery.error.message}</AlertDescription></Alert>;
  if (!topology) return <Loader size={14} className="spin" aria-label="Loading the network map" />;

  return (
    <div className={styles.map}>
      <div className={styles.toolbar}>
        <nav className={styles.crumbs} aria-label="Map level">
          {paired && <button type="button" className={styles.link} aria-current={level === "servers" ? "page" : undefined} onClick={() => goTo("servers")}>All servers</button>}
          {level === "server" && <>
            {paired && <ChevronRight size={12} aria-hidden />}
            <button type="button" className={styles.link} aria-current={focus ? undefined : "page"} onClick={() => { setFocus(null); setSelection(null); void fitAll(); }}>{serverName}</button>
          </>}
          {level === "server" && focus && <><ChevronRight size={12} aria-hidden /><span aria-current="page">{focus}</span></>}
        </nav>
        {level === "server" && <>
          <Input type="search" className={styles.search} placeholder="Find a name, IP, port or hostname" aria-label="Find on the map" value={query} onChange={(e) => setQuery(e.target.value)} />
          <Button type="button" size="xs" variant={warningsOnly ? "default" : "outline"} aria-pressed={warningsOnly} onClick={() => setWarningsOnly((on) => !on)}>Warnings only</Button>
          <Button type="button" size="xs" variant="outline" onClick={() => setSelection({ type: "internet" })}>All ways in</Button>
        </>}
      </div>
      {topologyQuery.error && <Alert variant="destructive" className="mb-2"><AlertDescription>Refresh failed. Showing the last map.</AlertDescription></Alert>}
      <div className={styles.stage}>
        <div className={styles.canvas}>
          <ReactFlow
            colorMode="dark"
            nodes={graph.nodes}
            edges={graph.edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodeClick={onNodeClick}
            onPaneClick={() => setSelection(null)}
            onMoveEnd={onMoveEnd}
            nodesDraggable={false}
            nodesConnectable={false}
            nodesFocusable={false}
            edgesFocusable={false}
            elementsSelectable={false}
            minZoom={0.1}
            maxZoom={2}
          >
            <Background gap={24} />
            <Controls showInteractive={false} onFitView={() => void fitAll()} />
          </ReactFlow>
        </div>
        {selection && <DetailPanel topology={topology} peers={controlled} selection={selection} onSelect={setSelection} onClose={() => setSelection(null)} />}
      </div>
      {level === "server" ? (
        <div className={styles.legend}>
          <span className={styles.keyHttps}>HTTPS</span>
          <span className={styles.keyWarn}>Plain HTTP, public TCP or published port</span>
          <span className={styles.keyDown}>Down</span>
          <Hint>{paired ? "Click a box to zoom in; zoom out past the whole server to see your paired servers." : "Click a box to zoom in."}</Hint>
        </div>
      ) : (
        <Hint className="mt-2">Zoom in, or click this server, to go back to its map.</Hint>
      )}
    </div>
  );
}

export default function NetworkMap() {
  return <ReactFlowProvider><Canvas /></ReactFlowProvider>;
}
