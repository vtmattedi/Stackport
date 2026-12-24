import { useQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../../api/client";
import { TimeAgo } from "../../components/TimeAgo";
import { Segmented } from "../../components/ui/segmented";
import styles from "./Activity.module.scss";

export const DELIVERY_HISTORY_KEY = ["notifications", "delivery"];

const CHANNELS = [{ value: "all", label: "All" }, { value: "email", label: "Email" }, { value: "web_push", label: "Browser push" }] as const;

/** Every message Stackport tried to send, and whether it was accepted. */
export function NotificationHistory() {
  const [params, setParams] = useSearchParams();
  const channel = CHANNELS.find(({ value }) => value === params.get("channel"))?.value ?? "all";
  const log = useQuery({
    queryKey: [...DELIVERY_HISTORY_KEY, channel],
    queryFn: () => api.getNotificationLogs(channel === "all" ? undefined : channel),
    refetchInterval: 15_000,
  });
  const entries = log.data ?? [];
  return (
    <>
      <div><Segmented label="Channel" value={channel} options={CHANNELS} onChange={(value) => setParams(value === "all" ? {} : { channel: value }, { replace: true })} /></div>
      {log.error && <p className="text-destructive" role="alert">{log.error.message}</p>}
      {entries.length === 0 ? !log.error && <p className={styles.none}>{log.isLoading ? "Loading…" : <>Nothing was sent yet. <Link className="ext-link" to="/settings/notifications">Choose what to be told about</Link></>}</p>
        : <ul className={styles.list}>{entries.map((entry) => (
          <li key={entry.id} className={styles.entry}>
            <span>{entry.subject || (entry.eventType === "test" ? "Test message" : entry.eventType.replace(/_/g, " "))}{entry.projectName && <small>{entry.projectName}</small>}</span>
            <span><span data-ok={entry.result === "ok"}>{entry.result !== "ok" ? "Not sent" : entry.channel === "web_push" ? "Accepted by the browser's push service" : "Sent"}</span>
              {entry.errorMessage && <details><summary>Details</summary>{entry.errorMessage}</details>}</span>
            <TimeAgo ts={entry.sentAt} />
            <small>{entry.channel === "web_push" ? "Browser push" : "Email"}</small>
          </li>
        ))}</ul>}
    </>
  );
}
