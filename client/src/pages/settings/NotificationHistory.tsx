import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { api } from "../../api/client";
import { AppSelect } from "../../components/AppSelect";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Hint } from "../../components/ui/text";
import { formatShortDateTime } from "../../lib/format";

export const DELIVERY_HISTORY_KEY = ["notifications", "delivery"];

const CHANNELS = [
  { value: "", label: "All channels" },
  { value: "email", label: "Email" },
  { value: "web_push", label: "Browser push" },
];
const channelNames = new Map(CHANNELS.map(({ value, label }) => [value, label]));

export function NotificationHistory() {
  const [params, setParams] = useSearchParams();
  const selection = params.get("channel") ?? "";
  const channel = selection === "email" || selection === "web_push" ? selection : "";
  const log = useQuery({
    queryKey: [...DELIVERY_HISTORY_KEY, channel],
    queryFn: () => api.getNotificationLogs(channel || undefined),
    refetchInterval: 15_000,
  });
  const entries = log.data ?? [];

  return (
    <section className="card grid gap-3" aria-labelledby="notification-history-heading">
      <h3 id="notification-history-heading" className="card-title">Delivery history</h3>
      <div className="form-fields">
        <Field label="Channel" htmlFor="delivery-channel">
          <AppSelect id="delivery-channel" value={channel} options={CHANNELS} onValueChange={(value) => {
            const next = new URLSearchParams(params);
            if (value) next.set("channel", value);
            else next.delete("channel");
            setParams(next);
          }} />
        </Field>
        <div className="form-actions self-end">
          <Button type="button" size="sm" variant="outline" disabled={log.isFetching} onClick={() => void log.refetch()}>
            <RefreshCw size={13} className={log.isFetching ? "spin" : undefined} /> Refresh
          </Button>
        </div>
      </div>
      {log.error && <Hint role="alert">{log.error.message}</Hint>}
      {log.isLoading ? <Hint role="status">Loading delivery history…</Hint> :
        log.data && (entries.length === 0 ? <Hint>{channel ? "No delivery attempts for this channel." : "No notifications sent yet."}</Hint> : (
          <div className="table-wrap">
            <table className="record-table" role="table">
              <thead><tr><th>Event</th><th>Channel</th><th>Result</th><th>Project</th><th>Time</th></tr></thead>
              <tbody>{entries.map((entry) => (
                <tr key={entry.id}>
                  <td className="wrap-anywhere">
                    {entry.eventType === "test" ? "Test" : entry.eventType.replace(/_/g, " ")}
                    {entry.subject && <Hint>{entry.subject}</Hint>}
                  </td>
                  <td data-label="Channel">{channelNames.get(entry.channel) ?? entry.channel}</td>
                  <td data-label="Result">
                    <Badge variant="outline" className={entry.result === "ok" ? "text-[var(--success)] whitespace-normal" : "text-destructive"}>
                      {entry.result === "ok" ? entry.channel === "web_push" ? "Accepted by push service" : "Sent" : "Failed"}
                    </Badge>
                    {entry.errorMessage && <details className="mt-1 text-xs">
                      <summary className="cursor-pointer">Delivery error</summary>
                      <p className="wrap-anywhere">{entry.errorMessage}</p>
                    </details>}
                  </td>
                  <td data-label="Project" className="wrap-anywhere">{entry.projectName ?? "—"}</td>
                  <td data-label="Time"><time dateTime={entry.sentAt}>{formatShortDateTime(entry.sentAt, "Unknown")}</time></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ))}
    </section>
  );
}
