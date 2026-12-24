import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Loader, Search } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { api } from "../../api/client";
import type { ActivityItem, ActivityKind } from "../../api/types";
import { ActivityLine } from "../../components/ActivityLine";
import { RunLog } from "../../components/RunLog";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Segmented } from "../../components/ui/segmented";
import { Switch } from "../../components/ui/switch";
import { useRunningActionRecords } from "../../context/ActionTracker";
import { groupByDay } from "../../lib/activity";
import { formatShortDateTime } from "../../lib/format";
import listStyles from "../projects/ProjectList.module.scss";
import styles from "./Activity.module.scss";

const KINDS: readonly { value: "all" | ActivityKind; label: string }[] = [
  { value: "all", label: "All" }, { value: "deploy", label: "Deploys" }, { value: "change", label: "Changes" }, { value: "sign-in", label: "Sign-ins" },
];

/** Everything that happened on this server, newest first. The search and the filters live in the address. */
export function Timeline() {
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const kind = KINDS.find(({ value }) => value === params.get("kind"))?.value ?? "all";
  const reads = params.get("reads") === "1";
  const running = useRunningActionRecords().map(({ id }) => id).join();
  const [text, setText] = useState(q);

  const set = (name: string, value: string) => setParams((current) => {
    const next = new URLSearchParams(current);
    if (value) next.set(name, value); else next.delete(name);
    return next;
  }, { replace: true });

  // Not while typing: the address has no space at the end, and the next word needs it.
  useEffect(() => { setText((current) => (current.trim() === q ? current : q)); }, [q]);
  useEffect(() => {
    if (text.trim() === q) return;
    const timer = window.setTimeout(() => set("q", text.trim()), 250);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `set` only writes to the address
  }, [text, q]);

  const query = useInfiniteQuery({
    queryKey: ["activity", "timeline", q, kind, reads],
    queryFn: ({ pageParam }) => api.getActivity({ q, kind: kind === "all" ? undefined : kind, reads, before: pageParam || undefined, limit: 50 }),
    initialPageParam: "",
    getNextPageParam: (page) => page.next,
    refetchInterval: (state) => (state.state.data && state.state.data.pages.length > 1 ? false : 20_000),
    placeholderData: keepPreviousData,
  });
  // Loads the pages that are open again, so "Show older" keeps what it brought.
  const queries = useQueryClient();
  const seen = useRef(running);
  useEffect(() => {
    if (seen.current === running) return;
    seen.current = running;
    void queries.invalidateQueries({ queryKey: ["activity", "timeline"] });
  }, [running, queries]);
  const items = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data]);
  const days = groupByDay(items);

  return (
    <>
      <div className={listStyles.toolbar} style={{ marginBottom: 0 }}>
        <div className={listStyles.search}><Search size={15} aria-hidden="true" /><Input type="search" value={text} onChange={(event) => setText(event.target.value)} aria-label="Search the activity" placeholder="Search project, person or change" /></div>
        <Segmented label="Show" value={kind} options={KINDS} onChange={(value) => set("kind", value === "all" ? "" : value)} />
        <label className={styles.reads}><Switch checked={reads} onCheckedChange={(on) => set("reads", on ? "1" : "")} />Include reads and connections</label>
      </div>
      {query.error && <p className="text-destructive" role="alert">The activity could not be loaded: {query.error.message}</p>}
      {query.isPending ? <p className={styles.none}>Loading…</p>
        : days.length === 0 ? !query.error && <p className={styles.none}>{q || kind !== "all" ? "Nothing matches." : "Nothing has happened yet."}</p>
        : days.map((day) => (
          <section key={day.label} className={styles.day} aria-label={day.label}>
            <h2>{day.label}</h2>
            <ul>{day.items.map((item) => <Row key={item.id} item={item} />)}</ul>
          </section>
        ))}
      {query.hasNextPage && <Button type="button" variant="outline" className="self-center" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
        {query.isFetchingNextPage && <Loader size={14} className="spin" />}Show older</Button>}
    </>
  );
}

function Row({ item }: { item: ActivityItem }) {
  const [open, setOpen] = useState(false);
  const facts: [string, string | null | undefined][] = [
    ["When", formatShortDateTime(item.at)],
    ["Took", item.durationS === null ? null : `${item.durationS} s`],
    ["By", item.actor],
    ["Commit", item.commit ? [item.commit.sha?.slice(0, 7), item.commit.message?.split("\n")[0], item.commit.branch && `on ${item.commit.branch}`].filter(Boolean).join(" ") : null],
    ["Recorded as", item.action],
    ["Target", item.target],
  ];
  return (
    <li className={styles.item}>
      <div className={styles.row}>
        <ActivityLine item={item} exact />
        <button type="button" aria-expanded={open} aria-label={`Details of ${item.subject} ${item.text}`} onClick={() => setOpen(!open)}><ChevronDown size={16} /></button>
      </div>
      {open && <div className={styles.details}>
        <dl>{facts.map(([name, value]) => value && <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
        {item.runId && item.ok !== null && <RunLog id={item.runId} failed={item.ok === false} />}
        {item.meta && Object.keys(item.meta).length > 0 && <details><summary>Recorded data</summary><pre className="output-block">{JSON.stringify(item.meta, null, 2)}</pre></details>}
      </div>}
    </li>
  );
}
