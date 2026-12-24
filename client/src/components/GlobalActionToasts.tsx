import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import type { ActionSummary } from "../api/types";
import { actionTracker } from "../context/ActionTracker";
import { jsonEqual, useSystemSelector } from "../context/SystemContext";
import { usePhone } from "../hooks/useMediaQuery";
import { actionLabel, isCancelableProjectAction, isListedDeployment } from "../lib/actionLabels";
import { failureLines } from "../lib/deploySteps";
import { followedRun, onFollowedRunChange } from "../lib/followedRun";
import { truncateLabel } from "../lib/format";
import { notify } from "../lib/notify";
import { BuildProgressToast } from "./BuildProgressToast";

type ToastId = string | number;

/** Kinds that run a docker compose build/up, shown with a progress bar. */
const BUILD_PROGRESS_KINDS = new Set(["build", "compose", "deploy", "recreate", "restart", "force-rebuild", "rollback", "redeploy-service"]);
/** Kinds whose server flow already sends step-by-step nginx:flow / docker:flow events,
 *  which GlobalRealtime shows as toasts; a second toast here would duplicate them. */
const FLOW_TOASTED_KINDS = new Set(["nginx-apply", "nginx-app", "ssl-issue", "docker-prune"]);

function subjectOf(record: ActionSummary, projectNames: Record<number, string>): string | null {
  const domain = typeof record.meta?.["domain"] === "string" ? record.meta["domain"] : null;
  const service = typeof record.meta?.["service"] === "string" ? record.meta["service"] : null;
  const project = record.projectId !== undefined ? projectNames[record.projectId] ?? null : null;
  if (project && (domain || service)) return `${truncateLabel(project)} (${domain ?? service})`;
  return project ? truncateLabel(project) : domain;
}

async function failureMessage(record: ActionSummary, label: string): Promise<string> {
  const log = await api.getActionLog(record.id).catch(() => "");
  // The lines that say why; the whole log is one tap away.
  const why = failureLines(log, 1).join(" ").slice(0, 180);
  return why || `${label} failed`;
}

/**
 * One toast per server action, from start to finish, wherever it was started: this
 * tab, another tab, an auto-deploy, the MCP endpoint. Actions already running when the
 * page loads (or while the socket was down) are picked up by the tracker's resync.
 * On a phone only the outcome is a toast: the progress would cover the top of the page
 * for the whole run, and the button in the top bar already shows it.
 */
export function GlobalActionToasts() {
  const projectNames = useSystemSelector(
    (s) => Object.fromEntries((s.instances ?? []).map((p) => [p.id, p.name])) as Record<number, string>,
    jsonEqual,
  );
  const namesRef = useRef(projectNames);
  namesRef.current = projectNames;
  const navigate = useRef(useNavigate());
  const phone = usePhone();
  const phoneRef = useRef(phone);
  phoneRef.current = phone;

  useEffect(() => {
    // Undefined while a run has no toast on screen yet and only its outcome will be one.
    const toasts = new Map<string, ToastId | undefined>();
    const titleOf = (record: ActionSummary) => {
      const subject = subjectOf(record, namesRef.current);
      return `${subject ? `${subject}: ` : ""}${actionLabel(record.kind)}`;
    };

    // The deploy panel shows the run itself; its toast appears if the panel is closed first.
    const isFollowed = (record: ActionSummary) => record.projectId !== undefined && record.projectId === followedRun() && record.key.endsWith(":repo");

    const show = (record: ActionSummary) => {
      if (toasts.has(record.id) || FLOW_TOASTED_KINDS.has(record.kind) || isFollowed(record)) return;
      if (phoneRef.current) { toasts.set(record.id, undefined); return; }
      const title = titleOf(record);
      let toastId: ToastId = "";
      const projectId = record.projectId;
      const cancel = projectId !== undefined && isCancelableProjectAction(record.kind)
        ? {
            label: "Cancel",
            onClick: () => {
              notify.loading(`${title}: cancelling...`, { id: toastId });
              void api.cancelProjectAction(projectId, record.id)
                .then((result) => { if (!result.ok) throw new Error("The operation could not be interrupted at this stage."); })
                .catch((error) => notify.error(error, "Could not cancel the operation", { id: toastId }));
            },
          }
        : undefined;
      toastId = record.projectId !== undefined && BUILD_PROGRESS_KINDS.has(record.kind)
        ? notify.loading(
            <BuildProgressToast
              projectId={record.projectId}
              title={title}
              initialPhase={record.phase}
              initialProgress={record.progress}
              startedAt={record.startedAt}
              onDone={() => { /* completion comes from the tracker */ }}
            />,
            { action: cancel },
          )
        : notify.loading(`${title}...`, { action: cancel });
      toasts.set(record.id, toastId);
    };

    const finish = async (record: ActionSummary) => {
      if (!toasts.has(record.id)) return;
      const toastId = toasts.get(record.id);
      toasts.delete(record.id);
      const title = titleOf(record);
      if (record.meta?.["cancelledByUser"]) notify.success(`${title} cancelled.`, { id: toastId, action: undefined });
      else if (record.ok) notify.success(`${title} done.`, { id: toastId, action: undefined });
      else notify.error(new Error(`${title} failed`), `${title} failed`, {
        id: toastId, description: await failureMessage(record, actionLabel(record.kind)),
        action: record.projectId === undefined ? undefined : { label: "See why", onClick: () => void navigate.current(`/instances/${record.projectId}${isListedDeployment(record.kind) ? "/deployments" : ""}`) },
      });
    };

    for (const record of actionTracker.runningActions()) show(record);
    const offStart = actionTracker.onStarted(show);
    const offFinish = actionTracker.onFinished((record) => { void finish(record); });
    const offFollow = onFollowedRunChange(() => {
      for (const record of actionTracker.runningActions()) {
        if (!isFollowed(record)) { show(record); continue; }
        const toastId = toasts.get(record.id);
        if (toastId !== undefined) notify.dismiss(toastId);
        toasts.delete(record.id);
      }
    });
    return () => {
      offFollow();
      offStart();
      offFinish();
      for (const id of toasts.values()) if (id !== undefined) notify.dismiss(id);
    };
  }, []);

  return null;
}
