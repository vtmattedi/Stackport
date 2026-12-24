import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../../api/client";
import type { GithubDelivery, Instance } from "../../api/types";
import { useConfirm } from "../../components/ConfirmDialog";
import { TimeAgo } from "../../components/TimeAgo";
import { Button } from "../../components/ui/button";
import { Segmented } from "../../components/ui/segmented";
import { useSystemSelector } from "../../context/SystemContext";
import { formatShortDateTime } from "../../lib/format";
import { sourceControlPath } from "../../lib/sourceControl";
import styles from "./Activity.module.scss";

const DELIVERY_KEY = ["github-app", "deliveries"];
const FILTERS = [
  { value: "all", label: "All" }, { value: "failed", label: "Failed" }, { value: "ignored", label: "Ignored" }, { value: "processed", label: "Used" }, { value: "received", label: "Waiting" },
] as const;
type Filter = (typeof FILTERS)[number]["value"];
const OUTCOME = new Map([["failed", "Failed"], ["ignored", "Not needed"], ["processed", "Used"], ["received", "Waiting"]]);

function timestamp(value: string) {
  return value.includes("T") ? value : value.replace(" ", "T") + "Z";
}

function eventText(delivery: GithubDelivery) {
  return delivery.event.replace(/_/g, " ") + (delivery.action ? ", " + delivery.action.replace(/_/g, " ") : "");
}

function replayEffect(delivery: GithubDelivery) {
  switch (delivery.event) {
    case "push": return "A matching branch push may start or queue a deployment.";
    case "release": return "A matching release may start or queue a deployment.";
    case "check_suite":
    case "workflow_run": return "A completed check may release a deployment waiting for CI.";
    case "installation":
    case "installation_repositories": return "The event may update the installation or its repository access.";
    default: return "Stackport will reprocess the event with the current connection settings.";
  }
}

/** What GitHub sent, for the whole App or for one instance (`?project=`). */
export function GithubDeliveries() {
  const [params] = useSearchParams();
  const requested = params.get("project");
  const instances = useSystemSelector((snapshot) => snapshot.instances);
  const instance = requested ? instances?.find(({ id }) => String(id) === requested) : undefined;
  if (requested && !instances) return <p className={styles.none}>Loading…</p>;
  if (requested && !instance) return <p className={styles.none}>That project is not here any more. <Link className="ext-link" to="/activity/github">Show every project</Link></p>;
  return (
    <>
      {instance && <p className="text-sm text-[var(--dim)]">Only {instance.name}. <Link className="ext-link" to="/activity/github">Show every project</Link></p>}
      {instance && instance.githubAuthMode !== "app" ? <RepositoryDeliveries instance={instance} /> : <AppDeliveries project={instance} />}
    </>
  );
}

/** A webhook on the repository itself, for projects that do not use the GitHub App. */
function RepositoryDeliveries({ instance }: { instance: Instance }) {
  const uses = instance.sourceType !== "upload" && instance.deployTrigger === "webhook";
  const query = useQuery({ queryKey: ["project", instance.id, "webhook"], queryFn: () => api.getProjectWebhook(instance.id), enabled: uses, retry: false });
  const deliveries = query.data?.details?.deliveries ?? [];
  if (!uses) return <p className={styles.none}>GitHub sends nothing for this project: {instance.sourceType === "upload" ? "its files were uploaded" : instance.deployTrigger === "manual" ? "it is deployed by hand" : "Stackport looks for new commits itself"}.</p>;
  if (query.error) return <p className="text-destructive" role="alert">{query.error.message}</p>;
  if (deliveries.length === 0) return <p className={styles.none}>{query.isLoading ? "Loading…" : "GitHub has sent nothing for this project yet."}</p>;
  return <ul className={styles.list}>{deliveries.map((delivery) => (
    <li key={delivery.id} className={styles.entry}>
      <span>{delivery.event}{delivery.ref && <small className="mono">{delivery.ref}</small>}</span>
      <span>{delivery.outcome}{delivery.detail && <small>{delivery.detail}</small>}</span>
      <TimeAgo ts={timestamp(delivery.receivedAt)} />
    </li>
  ))}</ul>;
}

function AppDeliveries({ project }: { project?: Instance }) {
  const confirm = useConfirm();
  const cache = useQueryClient();
  const settings = useQuery({ queryKey: ["github-app", "settings"], queryFn: api.getGithubSettings });
  const installationId = project?.githubInstallationId;
  const repositoryId = project?.githubRepositoryId;
  const binding = installationId && repositoryId ? { installationId, repositoryId } : undefined;
  const bound = !project || !!binding;
  const query = useQuery({
    queryKey: [...DELIVERY_KEY, binding],
    queryFn: () => api.getGithubDeliveries(binding),
    enabled: bound && !!settings.data?.app,
  });
  const [filter, setFilter] = useState<Filter>("all");
  const [replaying, setReplaying] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ id: string; message: string; error: boolean } | null>(null);
  const rows = query.data?.deliveries ?? [];
  const shown = rows.filter((delivery) => filter === "all" || filter === delivery.status);

  async function replay(delivery: GithubDelivery) {
    if (replaying) return;
    setReplaying(delivery.deliveryId);
    setFeedback(null);
    try {
      const agreed = await confirm({
        title: "Replay what GitHub sent?",
        description: replayEffect(delivery),
        confirmLabel: "Replay",
        body: <dl className="grid min-w-0 grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm wrap-anywhere">
          <dt>Repository</dt><dd className="mono">{delivery.repository ?? project?.githubRepo ?? "Installation event"}</dd>
          <dt>Event</dt><dd>{eventText(delivery)}</dd>
          {delivery.ref && <><dt>Ref</dt><dd className="mono">{delivery.ref}</dd></>}
          <dt>Received</dt><dd>{formatShortDateTime(timestamp(delivery.receivedAt), "Unknown time")}</dd>
          <dt>Delivery ID</dt><dd className="mono">{delivery.deliveryId}</dd>
        </dl>,
      });
      if (!agreed) return;
      const response = await api.replayGithubDelivery(delivery.deliveryId);
      await cache.invalidateQueries({ queryKey: DELIVERY_KEY });
      setFeedback({ id: delivery.deliveryId, message: response.status === "failed" ? "It failed again." : `Sent again: ${(OUTCOME.get(response.status) ?? response.status).toLowerCase()}.`, error: response.status === "failed" });
    } catch (error) {
      setFeedback({ id: delivery.deliveryId, message: error instanceof Error ? error.message : "Could not replay the delivery.", error: true });
    } finally { setReplaying(null); }
  }

  if (settings.error) return <p className="text-destructive" role="alert">{settings.error.message}</p>;
  if (settings.isLoading) return <p className={styles.none}>Loading…</p>;
  if (!settings.data?.app) return <p className={styles.none}>No GitHub App is connected, so GitHub sends nothing here. <Link className="ext-link" to={sourceControlPath("connection")}>Connect GitHub</Link></p>;
  if (!bound) return <p className={styles.none}>This project is not linked to a repository of the GitHub App.</p>;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Segmented label="Result" value={filter} onChange={setFilter} options={FILTERS.map((option) => ({ ...option, count: option.value === "all" ? rows.length : rows.filter(({ status }) => status === option.value).length }))} />
        <Button type="button" variant="outline" size="icon" className="ml-auto" disabled={query.isFetching} onClick={() => void query.refetch()} aria-label="Refresh"><RefreshCw size={15} className={query.isFetching ? "spin" : undefined} /></Button>
      </div>
      {query.error && <p className="text-destructive" role="alert">{query.error.message}</p>}
      {shown.length === 0 ? <p className={styles.none}>{query.isLoading ? "Loading…" : rows.length ? "Nothing matches." : "GitHub has sent nothing yet."}</p>
        : <ul className={styles.list}>{shown.map((delivery) => (
          <li key={delivery.deliveryId} className={styles.entry}>
            <span>{eventText(delivery)}<small className="mono">{delivery.repository ?? "The whole installation"}{delivery.ref ? ` ${delivery.ref.replace("refs/heads/", "")}` : ""}</small></span>
            <span><span data-ok={delivery.status === "failed" ? "false" : delivery.status === "processed" ? "true" : undefined}>{OUTCOME.get(delivery.status) ?? delivery.status}{delivery.attempts > 1 ? ` after ${delivery.attempts} tries` : ""}</span>
              {delivery.detail && <small>{delivery.detail}</small>}</span>
            <TimeAgo ts={timestamp(delivery.receivedAt)} />
            <Button type="button" size="sm" variant="outline" disabled={replaying !== null} aria-label={`Replay ${eventText(delivery)} for ${delivery.repository ?? "the installation"}`} onClick={() => void replay(delivery)}>Replay</Button>
            {feedback?.id === delivery.deliveryId && <p role={feedback.error ? "alert" : "status"} className={feedback.error ? "text-destructive" : undefined}>{feedback.message}</p>}
          </li>
        ))}</ul>}
    </>
  );
}
