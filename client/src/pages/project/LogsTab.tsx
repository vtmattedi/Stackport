import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, Download, Pause, Play, Search, TriangleAlert } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "../../components/ui/tabs";
import { AppSelect } from "../../components/AppSelect";
import { useSocket } from "../../context/SocketContext";
import { useContainerLogStream, type ContainerLogStreamStatus } from "../../hooks/useContainerLogStream";
import { appendLogLines, createLogReader, type LogLine } from "../../lib/logLines";
import { cn } from "../../lib/utils";
import { useProjectPage } from "./ProjectContext";
import styles from "./LogsTab.module.scss";

/** Lines kept in the page. More would make scrolling heavy, and the older ones are still on the server. */
const KEEP = 3000;
const FLUSH_MS = 150;
/** The server allows a few more streams than this per person. */
const MAX_STREAMS = 8;
/** Before asking again after the server refused, usually because another tab holds the streams. */
const RETRY_MS = 5_000;
const AS_BUTTONS = 6;
const COLOURS = ["#9a9dff", "#5fb7e8", "#4fbfb3", "#c28cf0", "#e9b44c", "#f29bb6"];

/** Every container's output in one live view. */
export default function LogsTab() {
  const { instance, docker } = useProjectPage();
  const [params, setParams] = useSearchParams();
  const containers = useMemo(() => docker?.stack?.containers ?? [], [docker]);
  const services = useMemo(() => [...new Set(containers.map((item) => item.service ?? item.name))], [containers]);
  const wanted = params.get("service");
  const service = wanted !== null && services.includes(wanted) ? wanted : "";
  const followed = containers.filter((item) => !service || (item.service ?? item.name) === service).slice(0, MAX_STREAMS);

  const [lines, setLines] = useState<LogLine[]>([]);
  const [filter, setFilter] = useState("");
  const [problems, setProblems] = useState(false);
  const [paused, setPaused] = useState(false);
  const [atEnd, setAtEnd] = useState(true);
  const [status, setStatus] = useState<Record<string, ContainerLogStreamStatus>>({});
  const [failure, setFailure] = useState("");
  const pending = useRef<LogLine[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const ids = useRef(0);
  const nextId = useCallback(() => ++ids.current, []);

  const receive = useCallback((added: LogLine[]) => { pending.current.push(...added); }, []);
  const report = useCallback((id: string, next: ContainerLogStreamStatus) => setStatus((current) => (current[id] === next ? current : { ...current, [id]: next })), []);
  // A busy container writes far faster than anyone reads, so lines are added in batches.
  useEffect(() => {
    if (paused) return;
    const timer = window.setInterval(() => {
      if (pending.current.length === 0) return;
      const added = pending.current;
      pending.current = [];
      setLines((current) => appendLogLines(current, added, KEEP));
    }, FLUSH_MS);
    return () => window.clearInterval(timer);
  }, [paused]);
  useEffect(() => { pending.current = []; setLines([]); }, [service]);

  const needle = filter.trim().toLowerCase();
  const visible = useMemo(() => lines.filter((line) => (!problems || line.level !== null) && (!needle || line.text.toLowerCase().includes(needle))), [lines, needle, problems]);
  useEffect(() => {
    if (atEnd && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [visible, atEnd]);

  function choose(next: string) {
    const query = new URLSearchParams(params);
    if (next) query.set("service", next); else query.delete("service");
    setParams(query, { replace: true });
  }

  function download() {
    const text = visible.map((line) => `${line.at ?? ""} ${line.service} | ${line.text}`).join("\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    link.download = `${instance.name}${service ? `-${service}` : ""}.log`;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  const refused = followed.filter((item) => status[item.id] === "error");
  const live = followed.some((item) => status[item.id] === "open");
  const colour = (name: string) => COLOURS[services.indexOf(name) % COLOURS.length];

  return (
    <div className={styles.logs}>
      {followed.map((item) => <Stream key={`${item.id}-${service}`} containerId={item.id} running={item.state === "running"} service={item.service ?? item.name} nextId={nextId} onLines={receive} onStatus={report} onFailure={setFailure} />)}
      <div className={styles.toolbar}>
        <label className={styles.filter}><Search size={15} aria-hidden="true" /><Input type="search" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Filter lines" aria-label="Filter lines" /></label>
        {services.length > 1 && (services.length > AS_BUTTONS
          ? <AppSelect ariaLabel="Container" value={service} onValueChange={choose} triggerClassName={styles.select} options={[{ value: "", label: "All containers" }, ...services.map((name) => ({ value: name, label: name }))]} />
          : <Tabs value={service || "*"} onValueChange={(next) => choose(next === "*" ? "" : next)}><TabsList aria-label="Container">
            <TabsTrigger value="*">All</TabsTrigger>{services.map((name) => <TabsTrigger key={name} value={name}>{name}</TabsTrigger>)}
          </TabsList></Tabs>)}
        <Button type="button" variant="outline" aria-pressed={problems} className={problems ? styles.pressed : undefined} onClick={() => setProblems(!problems)}><TriangleAlert size={14} />Errors and warnings</Button>
        <span className={styles.end}>
          <span className={styles.live} data-live={(live && !paused) || undefined}>{paused ? "Paused" : live ? "Live" : followed.some((item) => status[item.id] === "starting") ? "Connecting" : "Not live"}</span>
          <Button type="button" variant="outline" size="icon" onClick={() => setPaused(!paused)} aria-label={paused ? "Go on" : "Pause"} title={paused ? "Go on" : "Pause"}>{paused ? <Play size={15} /> : <Pause size={15} />}</Button>
          <Button type="button" variant="outline" size="icon" onClick={download} disabled={visible.length === 0} aria-label="Download these lines" title="Download these lines"><Download size={15} /></Button>
        </span>
      </div>
      <div className={styles.frame}>
        <div ref={box} className={styles.box} tabIndex={0} role="log" aria-live="off" aria-label="Log lines"
          onScroll={(event) => { const el = event.currentTarget; setAtEnd(el.scrollHeight - el.scrollTop - el.clientHeight < 32); }}>
          {visible.length === 0 ? <p className={styles.empty}>{failure || (docker && containers.length === 0 ? "Nothing runs for this project, so there is nothing to read." : lines.length > 0 ? "No line matches." : "Waiting for the first line…")}</p>
            : visible.map((line) => (
              <div key={line.id} className={styles.line} data-level={line.level ?? undefined}>
                <time dateTime={line.at ?? undefined}>{line.at ? new Date(line.at).toLocaleTimeString([], { hour12: false }) : ""}</time>
                {!service && services.length > 1 && <span className={styles.service} style={{ color: colour(line.service) }}>{line.service}</span>}
                <span className={styles.text}><Marked text={line.text} needle={needle} /></span>
              </div>
            ))}
        </div>
        {!atEnd && visible.length > 0 && <Button type="button" size="sm" className={styles.toEnd} onClick={() => setAtEnd(true)}><ArrowDown size={14} />Newest</Button>}
      </div>
      {refused.length > 0 && <p className={cn("muted-text", styles.capped)} role="status">No lines from {[...new Set(refused.map((item) => item.service ?? item.name))].join(", ")}: {failure} Trying again.</p>}
      {containers.length > MAX_STREAMS && !service && <p className={cn("muted-text", styles.capped)}>Showing the first {MAX_STREAMS} of {containers.length} containers. Choose one to see the others.</p>}
    </div>
  );
}

function Marked({ text, needle }: { text: string; needle: string }) {
  const at = needle ? text.toLowerCase().indexOf(needle) : -1;
  if (at < 0) return <>{text}</>;
  return <>{text.slice(0, at)}<mark>{text.slice(at, at + needle.length)}</mark>{text.slice(at + needle.length)}</>;
}

/** Follows one container. Draws nothing: its lines go to the shared view. */
function Stream({ containerId, running, service, nextId, onLines, onStatus, onFailure }: {
  containerId: string; running: boolean; service: string; nextId: () => number;
  onLines: (lines: LogLine[]) => void; onStatus: (id: string, status: ContainerLogStreamStatus) => void; onFailure: (message: string) => void;
}) {
  const read = useRef(createLogReader(service, nextId));
  const { connected } = useSocket();
  // Opening a stream again sends the last lines again; the ones already shown are left out. Only then: errors and
  // normal output come over separate pipes, so within one stream an older line can follow a newer one.
  const newest = useRef("");
  const shownUntil = useRef("");
  const receive = (chunk: string) => {
    const fresh = read.current(chunk).filter((line) => line.at === null || line.at > shownUntil.current);
    for (const line of fresh) if (line.at && line.at > newest.current) newest.current = line.at;
    onLines(fresh);
  };
  const { status, start } = useContainerLogStream({
    containerId, onData: receive, onExit: () => {}, onError: onFailure,
  });
  const open = useCallback(() => {
    read.current = createLogReader(service, nextId);
    shownUntil.current = newest.current;
    start();
  }, [service, nextId, start]);
  // After a lost connection, and when a stopped container runs again.
  useEffect(() => { if (connected) open(); }, [connected, running, open]);
  useEffect(() => {
    if (status !== "error" || !connected) return;
    const timer = window.setTimeout(open, RETRY_MS);
    return () => window.clearTimeout(timer);
  }, [status, connected, open]);
  useEffect(() => { onStatus(containerId, status); }, [containerId, status, onStatus]);
  return null;
}
