import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, RefreshCw, ScrollText, Search } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../api/client";
import type { AuditEntry, Instance } from "../api/types";
import { AppSelect } from "../components/AppSelect";
import { Disclosure } from "../components/Disclosure";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Field } from "../components/ui/field";
import { Input } from "../components/ui/input";
import { Hint } from "../components/ui/text";
import { useSystemSelector } from "../context/SystemContext";
import { formatShortDateTime } from "../lib/format";
import styles from "./Logs.module.scss";

const PAGE_SIZE = 25;
const DAY_MS = 86_400_000;

const RANGES = [
  { value: "always", label: "All time", days: 0 },
  { value: "1d", label: "Last 24 hours", days: 1 },
  { value: "1w", label: "Last 7 days", days: 7 },
  { value: "1m", label: "Last 30 days", days: 30 },
] as const;

type LogRange = typeof RANGES[number]["value"];
type LogFilters = { q: string; range: LogRange; actor: string; action: string; target: string };
const EMPTY_FILTERS: LogFilters = { q: "", range: "always", actor: "", action: "", target: "" };

const PROJECT_BY_ID = new Set([
  "project.build", "project.pull", "project.upload", "project.compose", "project.recreate", "project.rollback",
  "project.force-rebuild", "project.deploy", "project.github-deploy-on", "project.github-auth", "project.ingress-isolation",
  "project.compose-policy-enforcement", "project.compose-repair.publish", "project.hardening", "project.network-group", "project.stop", "project.stop-purge",
  "project.action-cancel", "project.redeploy-service", "project.drop-volumes",
]);

function targetOf(entry: AuditEntry, projects: Instance[]): { href: string; label: string } | undefined {
  const { action, target, meta } = entry;
  const link = (href: string, label = target) => ({ href, label });
  if (action === "project.delete") return undefined;
  const usesId = PROJECT_BY_ID.has(action) || action.startsWith("project.env-") || action === "repo-folder.rename";
  const prefix = target.split(":")[0];
  const explicitId = typeof meta?.["projectId"] === "number" ? meta["projectId"] : null;
  const id = explicitId ?? (usesId ? Number(prefix) : null);
  let project = id === null ? undefined : projects.find((item) => item.id === id);
  if (id === null && action.startsWith("project.")) {
    project = projects.find((item) => item.name === target);
    if (!project && (action.startsWith("project.domain-") || action.startsWith("project.tcp-exposure-"))) {
      project = projects.filter((item) => target.startsWith(item.name + ":")).sort((a, b) => b.name.length - a.name.length)[0];
    }
  }
  if (project) {
    const tab = action.startsWith("project.env-") ? "/variables"
      : action.startsWith("project.domain-") ? "/domains"
      : action.startsWith("project.tcp-exposure-") ? "/domains"
      : action === "project.deploy" || action === "project.restart" || action === "project.rollback" ? "/deployments" : "";
    return link("/instances/" + project.id + tab, target === String(project.id) ? project.name : target);
  }
  if (action.startsWith("host.reboot-")) return link("/server/updates#power", "Host power");
  if (action.startsWith("system.nginx-")) return link(action === "system.nginx-app-config" ? "/domains/console" : "/domains/proxy");
  if (action.startsWith("system.certbot-")) return link(action === "system.certbot-email" ? "/domains/hostnames" : "/domains/hostnames?q=" + encodeURIComponent(target));
  if (action.startsWith("docker.network-")) return link("/server/network");
  if (action === "system.docker-prune" || action === "system.docker-storage-thresholds" || action.startsWith("repo-folder.")) return link("/server/storage");
  if (action.startsWith("credential.")) return link("/settings/credentials");
  if (action.startsWith("domain.")) return link("/domains/hostnames");
  return undefined;
}

function filtersFrom(params: URLSearchParams): LogFilters {
  return {
    q: params.get("q")?.trim() ?? "",
    range: RANGES.find(({ value }) => value === params.get("range"))?.value ?? "always",
    actor: params.get("actor")?.trim() ?? "",
    action: params.get("action")?.trim() ?? "",
    target: params.get("target")?.trim() ?? "",
  };
}

function AuditFilters({ filters, onSearch }: { filters: LogFilters; onSearch: (next: LogFilters) => void }) {
  const [draft, setDraft] = useState(filters);
  const hasFilters = !!(filters.q || filters.actor || filters.action || filters.target || filters.range !== "always");
  const hasDraft = !!(draft.q || draft.actor || draft.action || draft.target || draft.range !== "always");

  return (
    <form className="card grid gap-3" aria-label="Audit filters" onSubmit={(event) => {
      event.preventDefault();
      onSearch({
        q: draft.q.trim(), range: draft.range, actor: draft.actor.trim(), action: draft.action.trim(), target: draft.target.trim(),
      });
    }}>
      <div className={styles.searchFields}>
        <Field label="Search" htmlFor="audit-search">
          <Input id="audit-search" type="search" placeholder="Actor, action or target" value={draft.q}
            onChange={(event) => setDraft({ ...draft, q: event.target.value })} />
        </Field>
        <Field label="Time range" htmlFor="audit-range">
          <AppSelect id="audit-range" value={draft.range} options={[...RANGES]} onValueChange={(value) => setDraft({ ...draft, range: value as LogRange })} />
        </Field>
      </div>
      <Disclosure title="More filters" defaultOpen={!!(filters.actor || filters.action || filters.target)}>
        <div className="form-fields">
          <Field label="Actor" htmlFor="audit-actor">
            <Input id="audit-actor" value={draft.actor} onChange={(event) => setDraft({ ...draft, actor: event.target.value })} />
          </Field>
          <Field label="Action" htmlFor="audit-action">
            <Input id="audit-action" value={draft.action} onChange={(event) => setDraft({ ...draft, action: event.target.value })} />
          </Field>
          <Field label="Target" htmlFor="audit-target">
            <Input id="audit-target" value={draft.target} onChange={(event) => setDraft({ ...draft, target: event.target.value })} />
          </Field>
        </div>
      </Disclosure>
      <div className="form-actions">
        <Button type="submit" size="sm"><Search size={13} /> Search</Button>
        <Button type="button" size="sm" variant="outline" disabled={!hasFilters && !hasDraft}
          onClick={() => { setDraft(EMPTY_FILTERS); onSearch(EMPTY_FILTERS); }}>Clear filters</Button>
      </div>
    </form>
  );
}

function AuditRecord({ entry, projects }: { entry: AuditEntry; projects: Instance[] }) {
  const target = targetOf(entry, projects);
  return (
    <li className={styles.record}>
      <div className={styles.recordSummary}>
        <time className={styles.recordTime} dateTime={entry.ts} title={entry.ts}>{formatShortDateTime(entry.ts, "Unknown time")}</time>
        <strong className="mono">{entry.action}</strong>
        <span>{target ? <Link className="ext-link" to={target.href}>{target.label}</Link> : entry.target === "-" ? "—" : entry.target}</span>
        <Badge variant="outline" className={entry.result === "ok" ? styles.success : styles.failure}>
          {entry.result === "ok" ? "Succeeded" : "Failed"}
        </Badge>
      </div>
      <details className={styles.recordDetails}>
        <summary>Details</summary>
        <dl className={styles.detailsFacts}>
          <div><dt>Actor</dt><dd className="mono">{entry.actor || "Unknown"}</dd></div>
          {target && target.label !== entry.target && <div><dt>Recorded target</dt><dd className="mono">{entry.target}</dd></div>}
        </dl>
        {entry.meta && Object.keys(entry.meta).length > 0 && <pre className={styles.metadata}>{JSON.stringify(entry.meta, null, 2)}</pre>}
      </details>
    </li>
  );
}

export default function Logs() {
  const [params, setParams] = useSearchParams();
  const projects = useSystemSelector((snapshot) => snapshot.instances);
  const filters = filtersFrom(params);
  const requested = Number(params.get("page") ?? "1");
  const page = Number.isSafeInteger(requested) && requested > 0 ? requested : 1;
  const range = RANGES.find(({ value }) => value === filters.range) ?? RANGES[0];
  const active = !!(filters.q || filters.actor || filters.action || filters.target || range.days);
  const query = useQuery({
    queryKey: ["audit-logs", filters, page],
    queryFn: () => api.getLogs({
      q: filters.q || undefined,
      actor: filters.actor || undefined,
      action: filters.action || undefined,
      target: filters.target || undefined,
      from: range.days ? new Date(Date.now() - range.days * DAY_MS).toISOString() : undefined,
      page,
      pageSize: PAGE_SIZE,
    }),
    refetchInterval: 15_000,
  });

  function applyFilters(next: LogFilters) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(next)) if (value && !(key === "range" && value === "always")) search.set(key, value);
    setParams(search);
  }

  function changePage(next: number) {
    setParams((current) => {
      const search = new URLSearchParams(current);
      if (next > 1) search.set("page", String(next));
      else search.delete("page");
      return search;
    });
  }

  const current = query.data?.page ?? page;
  const total = query.data?.total ?? 0;
  const pages = query.data?.totalPages ?? 1;
  const first = (current - 1) * PAGE_SIZE + 1;
  const last = Math.min(current * PAGE_SIZE, total);

  return (
    <main className="main main-wide">
      <header className="page-header">
        <h1 className="page-title"><ScrollText size={20} />Audit log</h1>
        <div className="form-actions"><Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()} disabled={query.isFetching}>
          <RefreshCw size={13} className={query.isFetching ? "spin" : undefined} /> Refresh
        </Button></div>
      </header>
      <AuditFilters key={JSON.stringify(filters)} filters={filters} onSearch={applyFilters} />
      <section className="card" aria-label="Audit entries">
        {query.error && <Hint role="alert">{query.error.message}</Hint>}
        {query.isLoading ? <Hint role="status">Loading audit entries…</Hint> :
          !query.data ? null :
          query.data.entries.length === 0 ? <Hint>{active ? "No audit entries match your filters." : "No audit entries yet."}</Hint> : (
            <>
              <div className={styles.resultBar}>
                <Hint role="status">{first}–{last} of {total} · {range.label}</Hint>
                {pages > 1 && <nav className="form-actions" aria-label="Audit pages">
                  <Button type="button" variant="outline" size="sm" onClick={() => changePage(current - 1)} disabled={current <= 1 || query.isFetching}>
                    <ChevronLeft size={13} /> Previous
                  </Button>
                  <Hint>Page {current} of {pages}</Hint>
                  <Button type="button" variant="outline" size="sm" onClick={() => changePage(current + 1)} disabled={current >= pages || query.isFetching}>
                    Next <ChevronRight size={13} />
                  </Button>
                </nav>}
              </div>
              <ul className={styles.records} aria-label="Changes">{query.data.entries.map((entry, index) => (
                <AuditRecord key={entry.ts + "/" + entry.action + "/" + entry.target + "/" + index} entry={entry} projects={projects ?? []} />
              ))}</ul>
            </>
          )}
      </section>
    </main>
  );
}
