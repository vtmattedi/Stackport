import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { GitBranch, RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "../../api/client";
import type { GithubDelivery, Instance } from "../../api/types";
import { AppSelect } from "../../components/AppSelect";
import { useConfirm } from "../../components/ConfirmDialog";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Hint } from "../../components/ui/text";
import { formatShortDateTime } from "../../lib/format";
import { sourceControlPath } from "../../lib/sourceControl";

const DELIVERY_KEY = ["github-app", "deliveries"];
const FILTERS = [
  { value: "all", label: "All results" },
  { value: "failed", label: "Failed" },
  { value: "ignored", label: "Ignored" },
  { value: "processed", label: "Processed" },
  { value: "received", label: "Awaiting processing" },
];

function timestamp(value: string) {
  return value.includes("T") ? value : value.replace(" ", "T") + "Z";
}

function eventText(delivery: GithubDelivery) {
  return delivery.event + (delivery.action ? " / " + delivery.action : "");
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

function RepoWebhookDeliveries({ project }: { project: Instance }) {
  const query = useQuery({
    queryKey: ["project", project.id, "webhook"],
    queryFn: () => api.getProjectWebhook(project.id),
    enabled: project.deployTrigger === "webhook",
    retry: false,
  });
  const deliveries = query.data?.details?.deliveries ?? [];
  return (
    <section className="card grid gap-3" aria-labelledby="repo-delivery-heading">
      <h3 id="repo-delivery-heading" className="card-title">Repository webhook deliveries</h3>
      {project.deployTrigger !== "webhook" ? <Hint>This project uses a {project.deployTrigger === "manual" ? "manual trigger" : "poller trigger"}.</Hint>
        : query.isLoading ? <Hint role="status">Loading deliveries…</Hint>
          : query.error ? <Hint role="alert">{query.error.message}</Hint>
            : deliveries.length === 0 ? <Hint>No repository webhook deliveries recorded yet.</Hint>
              : <ul className="grid gap-2">{deliveries.map((delivery) => (
                <li key={delivery.id} className="grid gap-2 rounded border border-border p-3 wrap-anywhere">
                  <div className="flex flex-wrap items-center gap-2">
                    <strong className="text-sm">{delivery.event}</strong>
                    <Badge variant="outline">{delivery.outcome}</Badge>
                    <Hint>{formatShortDateTime(timestamp(delivery.receivedAt), "Unknown time")}</Hint>
                  </div>
                  {delivery.ref && <Hint className="mono">{delivery.ref}</Hint>}
                  {delivery.detail && <Hint>{delivery.detail}</Hint>}
                </li>
              ))}</ul>}
      <Link className="ext-link text-sm" to={"/projects/" + project.id + "/settings"}>Open project webhook settings</Link>
    </section>
  );
}

export function GithubDeliveriesSection({ project }: { project?: Instance }) {
  if (project?.sourceType === "upload") return <section className="card"><Hint>Uploaded projects have no GitHub deliveries.</Hint></section>;
  if (project && project.githubAuthMode !== "app") return <RepoWebhookDeliveries project={project} />;
  return <AppDeliveries project={project} />;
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
  const [filter, setFilter] = useState("all");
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
        title: "Replay GitHub delivery?",
        description: replayEffect(delivery),
        confirmLabel: "Replay delivery",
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
      setFeedback({ id: delivery.deliveryId, message: "Replay result: " + response.status, error: response.status === "failed" });
    } catch (error) {
      setFeedback({ id: delivery.deliveryId, message: error instanceof Error ? error.message : "Could not replay the delivery.", error: true });
    } finally { setReplaying(null); }
  }

  return (
    <section className="card grid gap-3" aria-labelledby="github-deliveries-heading">
      <h3 className="card-title" id="github-deliveries-heading"><GitBranch size={14} />GitHub App deliveries</h3>
      {settings.error ? <Hint role="alert">{settings.error.message}</Hint> :
        settings.isLoading ? <Hint role="status">Checking the GitHub connection…</Hint> :
          !settings.data?.app ? <Hint>Connect a <Link className="ext-link" to={sourceControlPath("connection", project?.id)}>GitHub App</Link> to receive App deliveries.</Hint> :
            !bound ? <Hint>The project has no current GitHub App repository binding.</Hint> : <>
              <div className="form-fields">
                <Field label="Result" htmlFor="github-delivery-result">
                  <AppSelect id="github-delivery-result" value={filter} onValueChange={setFilter} options={FILTERS} />
                </Field>
                <div className="form-actions self-end"><Button type="button" size="sm" variant="outline"
                  disabled={query.isFetching} onClick={() => void query.refetch()}><RefreshCw size={13} /> Refresh deliveries</Button></div>
              </div>
              {query.error && <Hint role="alert">{query.error.message}</Hint>}
              {feedback && !shown.some((delivery) => delivery.deliveryId === feedback.id) && (
                <Hint role={feedback.error ? "alert" : "status"}>{feedback.message}</Hint>
              )}
              {query.isLoading ? <Hint role="status">Loading deliveries…</Hint> : query.data && (
                shown.length === 0 ? <Hint>{rows.length ? "No deliveries match this result." : "No GitHub App deliveries recorded yet."}</Hint> :
                  <ul className="grid gap-2">{shown.map((delivery) => (
                    <li key={delivery.deliveryId} className="grid gap-2 rounded border border-border p-3 wrap-anywhere">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <strong className="text-sm">{eventText(delivery)}</strong>
                        <Badge variant="outline" className={delivery.status === "failed" ? "text-destructive" : undefined}>{delivery.status}</Badge>
                      </div>
                      <Hint className="mono">{delivery.repository ?? "Installation event"}{delivery.ref ? " · " + delivery.ref : ""}</Hint>
                      <Hint>{formatShortDateTime(timestamp(delivery.receivedAt), "Unknown time")} · {delivery.attempts} {delivery.attempts === 1 ? "attempt" : "attempts"}</Hint>
                      {delivery.detail && <Hint>{delivery.detail}</Hint>}
                      <div className="form-actions"><Button type="button" size="sm" variant="outline" disabled={replaying !== null}
                        aria-label={"Review replay for " + delivery.deliveryId} onClick={() => void replay(delivery)}>Review replay</Button></div>
                      {feedback?.id === delivery.deliveryId && (feedback.error
                        ? <Alert variant="destructive"><AlertDescription>{feedback.message}</AlertDescription></Alert>
                        : <Hint role="status">{feedback.message}</Hint>)}
                    </li>
                  ))}</ul>
              )}
            </>}
    </section>
  );
}
