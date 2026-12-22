import { lazy, Suspense, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Box, ChevronDown, ChevronRight, FileText, Hammer, Layers, Loader, Play, Radio, Square, SquareTerminal } from "lucide-react";
import { api, ApiError } from "../../api/client";
import type { ComposeStack, ContainerInfo, Instance } from "../../api/types";
import { ListFilter } from "../../components/ListFilter";
import { useConfirm } from "../../components/ConfirmDialog";
import { ServiceError } from "../../components/ServiceError";
import { StatusChip } from "../../components/StatusChip";
import { SubShellSectionHeader } from "../../components/SubShell";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card";
import { Stack } from "../../components/ui/stack";
import { Tabs, TabsList, TabsTrigger } from "../../components/ui/tabs";
import { Hint } from "../../components/ui/text";
import { useSystem } from "../../context/SystemContext";
import { notify } from "../../lib/notify";
import { cn } from "../../lib/utils";
import MaintenanceSection from "../settings/MaintenanceSection";
import StorageSection from "../settings/StorageSection";
import styles from "../System.module.scss";
import { NetworkHeadroomNotice } from "./NetworkHeadroomNotice";
import { OutputBlock } from "./OutputBlock";

// The terminal dialogs pull in xterm (~90 KB gzipped); load it only when one opens.
const ContainerShellDialog = lazy(() => import("../../components/ContainerShellDialog").then((m) => ({ default: m.ContainerShellDialog })));
const ContainerLogDialog = lazy(() => import("../../components/ContainerLogDialog").then((m) => ({ default: m.ContainerLogDialog })));

type ComposeOp = "up" | "down" | "build";
type Result = { ok: boolean; output: string };

const EXPANDED_KEY = "stackport_system_expanded_stacks";

function readExpanded(): Record<string, boolean> {
  try {
    const value = localStorage.getItem(EXPANDED_KEY);
    return value ? JSON.parse(value) as Record<string, boolean> : {};
  } catch {
    return {};
  }
}

/** The project a Compose stack belongs to. Stackport runs a project in a folder named `<id>-<slug>`, and Compose names the stack after it. */
function projectOfStack(stack: ComposeStack, instances: Instance[]): Instance | null {
  const id = /^(\d+)-/.exec(stack.name)?.[1];
  return id === undefined ? null : instances.find((project) => project.id === Number(id)) ?? null;
}

type StackState = "running" | "partial" | "stopped";

/** Every container up, some up, or none. */
function stackState(stack: ComposeStack): StackState {
  const running = stack.containers.filter((c) => c.state === "running").length;
  return running === 0 ? "stopped" : running === stack.containers.length ? "running" : "partial";
}

function StateBadge({ state }: { state: string }) {
  const s = state.toLowerCase();
  const tone = s === "running" ? styles.stateRunning : s === "exited" || s === "dead" ? styles.stateStopped : s === "paused" ? styles.statePaused : styles.stateUnknown;
  return <span className={cn(styles.stateDot, tone)} title={state} />;
}

function ContainerList({ containers }: { containers: ContainerInfo[] }) {
  const [loadingLogsId, setLoadingLogsId] = useState<string | null>(null);
  const [logsResult, setLogsResult] = useState<{ container: ContainerInfo; lines: number; ok: boolean; output: string } | null>(null);
  const [shellContainer, setShellContainer] = useState<ContainerInfo | null>(null);
  const [logStreamContainer, setLogStreamContainer] = useState<ContainerInfo | null>(null);

  async function viewLogs(container: ContainerInfo) {
    setLoadingLogsId(container.id);
    try {
      const result = await api.getDockerContainerLogs(container.id);
      setLogsResult({ container, lines: result.lines, ok: result.ok, output: result.output });
      if (!result.ok) notify.error(new Error(result.output), `Failed to read ${container.name} logs`);
    } catch (err) {
      notify.error(err, `Failed to read ${container.name} logs`);
    } finally {
      setLoadingLogsId(null);
    }
  }

  if (containers.length === 0) return <div className={styles.compactEmpty}>No containers.</div>;
  return (
    <>
      <ul className={styles.containerList} aria-label="Containers">
          {containers.map((c) => (
            <li key={c.id} className={styles.containerRecord}>
              <div>
                <h4 className="mono text-sm font-semibold">{c.service ?? c.name}</h4>
                <div className={styles.containerStatus}><StateBadge state={c.state} />{c.status || c.state}</div>
                {c.healthCheckIgnored && <Hint>Excluded from project health</Hint>}
              </div>
              <div className="form-actions" aria-label={`Tools for ${c.name}`} role="group">
                <Button type="button" variant="outline" size="sm" onClick={() => void viewLogs(c)} disabled={loadingLogsId !== null} aria-label={`View ${c.name} logs`}>
                  {loadingLogsId === c.id ? <Loader size={12} className="spin" /> : <FileText size={12} />} Logs
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={() => setLogStreamContainer(c)} aria-label={`Live logs for ${c.name}`}>
                  <Radio size={12} /> Live logs
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={() => setShellContainer(c)} disabled={c.state !== "running"}
                  title={c.state === "running" ? undefined : "Start the container to open a shell"} aria-label={`Open shell in ${c.name}`}>
                  <SquareTerminal size={12} /> Shell
                </Button>
              </div>
              <details className={styles.containerDetails}>
                <summary>Container details</summary>
                <dl>
                  {c.service && <div><dt>Name</dt><dd className="mono">{c.name}</dd></div>}
                  <div><dt>Image</dt><dd className="mono">{c.image}</dd></div>
                  <div><dt>CPU</dt><dd>{c.stats?.cpu ?? "Unavailable"}</dd></div>
                  <div><dt>Memory</dt><dd>{c.stats?.mem ?? "Unavailable"}{c.stats?.memPerc ? ` (${c.stats.memPerc})` : ""}</dd></div>
                  <div><dt>Ports</dt><dd className="mono">{c.ports || "None"}</dd></div>
                </dl>
              </details>
            </li>
          ))}
      </ul>
      {logsResult && (
        <div className={styles.containerLogs}>
          <div className={styles.resultHeader}>
            <FileText size={12} />
            <span className="mono">{logsResult.container.service ?? logsResult.container.name}</span>
            <span className="muted-text">last {logsResult.lines} lines</span>
          </div>
          <OutputBlock output={logsResult.output} ok={logsResult.ok} onDismiss={() => setLogsResult(null)} />
        </div>
      )}
      {shellContainer && <Suspense fallback={null}><ContainerShellDialog container={shellContainer} onClose={() => setShellContainer(null)} /></Suspense>}
      {logStreamContainer && <Suspense fallback={null}><ContainerLogDialog container={logStreamContainer} onClose={() => setLogStreamContainer(null)} /></Suspense>}
    </>
  );
}

/** Container tools are available here. Managed stacks keep their lifecycle controls on the project page. */
function StackRow({ stack, project, matches, onAction, activeOp, result, onDismissResult, open, onToggle }: {
  stack: ComposeStack;
  project: Instance | null;
  matches: ContainerInfo[];
  onAction: (stack: string, action: ComposeOp) => Promise<void>;
  activeOp: ComposeOp | null;
  result: Result | null;
  onDismissResult: () => void;
  open: boolean;
  onToggle: () => void;
}) {
  const busy = activeOp !== null;
  const runningCount = stack.containers.filter((c) => c.state === "running").length;
  const totalCount = stack.containers.length;
  const allRunning = totalCount > 0 && runningCount === totalCount;
  const anyRunning = runningCount > 0;

  return (
    <Card className={styles.stackCard}>
      <CardHeader className={styles.stackHeader}>
        <CardTitle className={cn("mono", styles.stackTitle)}>
          <button type="button" className={styles.stackToggle} onClick={onToggle} aria-expanded={open} aria-label={`${open ? "Collapse" : "Expand"} ${project?.name ?? stack.name}`}>
            {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            {project?.name ?? stack.name}
          </button>
        </CardTitle>
        <StatusChip ok={allRunning} labels={[`${runningCount}/${totalCount} running`, anyRunning ? `${runningCount}/${totalCount} running` : "stopped"]} />
        {!project && stack.configFiles[0] && <span className={cn("mono", styles.stackPath)}>{stack.configFiles[0]}</span>}
        <div className={cn("form-actions", styles.stackActions)}>
          {project ? (
            <Button type="button" variant="outline" size="xs" asChild><Link to={`/instances/${project.id}`}>Open instance</Link></Button>
          ) : (
            <>
              <Button type="button" variant="outline" size="xs" className={styles.successButton} onClick={() => void onAction(stack.name, "up")} disabled={busy} title="docker compose up">
                {activeOp === "up" ? <Loader size={12} className="spin" /> : <Play size={12} />}Start
              </Button>
              <Button type="button" variant="outline" size="xs" className={styles.dangerButton} onClick={() => void onAction(stack.name, "down")} disabled={busy} title="docker compose stop">
                {activeOp === "down" ? <Loader size={12} className="spin" /> : <Square size={12} />}Stop
              </Button>
              <Button type="button" variant="outline" size="xs" onClick={() => void onAction(stack.name, "build")} disabled={busy} title="docker compose build">
                {activeOp === "build" ? <Loader size={12} className="spin" /> : <Hammer size={12} />}Build
              </Button>
            </>
          )}
        </div>
      </CardHeader>
      {result && <CardContent className={styles.stackResult}><OutputBlock output={result.output} ok={result.ok} onDismiss={onDismissResult} /></CardContent>}
      {open && <CardContent className={styles.stackBody}><ContainerList containers={matches.length ? matches : stack.containers} /></CardContent>}
    </Card>
  );
}

/** Host > Docker: what runs (Stackport's projects first, then everything else on the machine), and, on its own tab, disk use and cleanup. */
export function DockerSection() {
  const { system: data, instances, refreshSystem: refresh } = useSystem();
  const confirm = useConfirm();
  const [params, setParams] = useSearchParams();
  const docker = data?.docker;
  const tab = params.get("view") === "storage" ? "disk" : "containers";
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | StackState>("all");
  const [expanded, setExpanded] = useState<Record<string, boolean>>(() => readExpanded());
  const [searchExpanded, setSearchExpanded] = useState<Record<string, boolean>>({});
  const [ops, setOps] = useState<Record<string, { op: ComposeOp | null; result: Result | null }>>({});

  useEffect(() => {
    try { localStorage.setItem(EXPANDED_KEY, JSON.stringify(expanded)); } catch { /* a remembered state is a convenience */ }
  }, [expanded]);

  async function composeAction(stackName: string, action: ComposeOp) {
    if (ops[stackName]?.op) return;
    if (action === "down" && !(await confirm({
      title: `Stop ${stackName}?`, description: "Stops the running containers in this Compose stack.",
      confirmLabel: "Stop stack", destructive: true,
    }))) return;
    const toastId = notify.loading(`${stackName}: docker compose ${action}...`);
    setOps((prev) => ({ ...prev, [stackName]: { op: action, result: null } }));
    try {
      const result = await api.composeAction(stackName, action);
      setOps((prev) => ({ ...prev, [stackName]: { op: null, result } }));
      if (result.ok) notify.success(`${stackName}: ${action} completed.`, { id: toastId });
      else notify.error(new Error(result.output || `${action} failed`), `${stackName}: ${action} failed`, { id: toastId });
      if (action !== "build") refresh();
    } catch (err) {
      const message = err instanceof ApiError ? err.message : "Action failed";
      setOps((prev) => ({ ...prev, [stackName]: { op: null, result: { ok: false, output: message } } }));
      notify.error(err, `${stackName}: ${action} failed`, { id: toastId });
    }
  }

  const stacks = docker?.stacks ?? [];
  const standalone = docker?.standalone ?? [];
  const known = instances ?? [];

  // Search looks at the stack and project name and at every container's name, service and image; the state filter is about the stack as a whole.
  const needle = query.trim().toLowerCase();
  const matches = (stack: ComposeStack): boolean => !needle || [stack.name, projectOfStack(stack, known)?.name ?? '', ...stack.containers.flatMap((c) => [c.name, c.service ?? '', c.image])].some((text) => text.toLowerCase().includes(needle));
  const containerMatches = (c: ContainerInfo): boolean => !needle || [c.name, c.service ?? '', c.image].some((text) => text.toLowerCase().includes(needle));
  const stateFilter = (state: StackState): boolean => filter === 'all' || filter === state;
  const shownStacks = stacks.filter((stack) => matches(stack) && stateFilter(stackState(stack)));
  const mine = shownStacks.filter((stack) => projectOfStack(stack, known));
  const others = shownStacks.filter((stack) => !projectOfStack(stack, known));
  const shownStandalone = standalone.filter((c) => containerMatches(c) && (filter === 'all' || (filter === 'running' ? c.state === 'running' : filter === 'stopped' ? c.state !== 'running' : false)));
  const stateCount = (state: StackState) => stacks.filter((stack) => stackState(stack) === state).length +
    standalone.filter((container) => (container.state === "running" ? "running" : "stopped") === state).length;
  const allContainers = [...stacks.flatMap((stack) => stack.containers), ...standalone];
  const running = allContainers.filter((c) => c.state === "running").length;

  const row = (stack: ComposeStack) => {
    const matches = needle ? stack.containers.filter(containerMatches) : [];
    const open = needle ? searchExpanded[stack.name] ?? (matches.length > 0 || !!expanded[stack.name]) : !!expanded[stack.name];
    const toggle = needle ? setSearchExpanded : setExpanded;
    return (
      <StackRow
        key={stack.name}
        stack={stack}
        project={projectOfStack(stack, known)}
        matches={matches}
        onAction={composeAction}
        activeOp={ops[stack.name]?.op ?? null}
        result={ops[stack.name]?.result ?? null}
        onDismissResult={() => setOps((prev) => ({ ...prev, [stack.name]: { op: null, result: null } }))}
        open={open}
        onToggle={() => toggle((prev) => ({ ...prev, [stack.name]: !open }))}
      />
    );
  };

  return (
    <>
      <SubShellSectionHeader
        title="Docker"
        icon={Box}
        meta={(
          <>
            {docker?.version && <span className="mono muted-text">v{docker.version}</span>}
            {docker && <StatusChip ok={!!docker.available} labels={["available", "unavailable"]} />}
          </>
        )}
        description="What is running on this machine, Docker's disk use, and the deploy folder."
      />
      {!docker ? (
        <Loader size={14} className="spin" />
      ) : !docker.available ? (
        <ServiceError service="Docker" reason={docker.reason} />
      ) : (
        <Stack gap={4}>
          <Tabs value={tab} onValueChange={(value) => setParams((current) => {
            const next = new URLSearchParams(current);
            if (value === "disk") next.set("view", "storage");
            else next.delete("view");
            return next;
          })}>
            <TabsList>
              <TabsTrigger value="containers"><Layers size={12} />Containers</TabsTrigger>
              <TabsTrigger value="disk">Disk &amp; maintenance</TabsTrigger>
            </TabsList>
          </Tabs>

          {tab === "containers" ? (
            <>
              <NetworkHeadroomNotice />
              <Hint>{stacks.length} {stacks.length === 1 ? "stack" : "stacks"}, {standalone.length} standalone · {running} of {allContainers.length} containers running</Hint>
              {stacks.length === 0 && standalone.length === 0 && <div className="empty">No containers found.</div>}
              {(stacks.length > 0 || standalone.length > 0) && (
                <ListFilter
                  label="stacks and containers"
                  query={query}
                  onQueryChange={(value) => { setQuery(value); setSearchExpanded({}); }}
                  placeholder="Search stack, project, container, service or image"
                  value={filter}
                  onValueChange={setFilter}
                  options={[
                    { value: "all", label: "All", count: stacks.length + standalone.length },
                    { value: "running", label: "Running", count: stateCount("running") },
                    { value: "partial", label: "Partly running", count: stateCount("partial") },
                    { value: "stopped", label: "Stopped", count: stateCount("stopped") },
                  ]}
                />
              )}
              {(stacks.length > 0 || standalone.length > 0) && mine.length === 0 && others.length === 0 && shownStandalone.length === 0 && <Hint>Nothing matches.</Hint>}
              {mine.length > 0 && (
                <Stack gap={2}>
                  <div className={cn(styles.sectionTitle, styles.subsectionTitle)}><Box size={12} />Stackport projects</div>
                  {mine.map(row)}
                </Stack>
              )}
              {others.length > 0 && (
                <Stack gap={2}>
                  <div className={cn(styles.sectionTitle, styles.subsectionTitle)}><Layers size={12} />Other stacks on this host</div>
                  {others.map(row)}
                </Stack>
              )}
              {shownStandalone.length > 0 && (
                <Stack gap={2}>
                  <div className={cn(styles.sectionTitle, styles.subsectionTitle)}><Layers size={12} />Standalone containers</div>
                  <ContainerList containers={shownStandalone} />
                </Stack>
              )}
            </>
          ) : (
            <Stack gap={4}>
              <StorageSection />
              <MaintenanceSection />
            </Stack>
          )}
        </Stack>
      )}
    </>
  );
}
