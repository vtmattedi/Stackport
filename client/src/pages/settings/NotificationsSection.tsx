import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { Button } from "../../components/ui/button";
import { Stack } from "../../components/ui/stack";
import BrowserPushSection from "./BrowserPushSection";
import { EmailNotifications } from "./EmailNotifications";
import { DELIVERY_HISTORY_KEY, NotificationHistory } from "./NotificationHistory";

const VIEWS = [
  { value: "email", label: "Email", href: "/settings/notifications" },
  { value: "push", label: "Browser push", href: "/settings/notifications?view=push" },
  { value: "history", label: "Delivery history", href: "/settings/notifications?view=history" },
] as const;

export default function NotificationsSection() {
  const cache = useQueryClient();
  const [params] = useSearchParams();
  const requested = params.get("view");
  const view = VIEWS.find(({ value }) => value === requested)?.value ?? "email";
  const [visited, setVisited] = useState(() => new Set([view]));
  useEffect(() => {
    setVisited((current) => current.has(view) ? current : new Set([...current, view]));
  }, [view]);

  function refreshHistory() {
    void cache.invalidateQueries({ queryKey: DELIVERY_HISTORY_KEY });
  }

  return (
    <Stack gap={4}>
      <nav className="form-actions" aria-label="Notification views">
        {VIEWS.map(({ value, label, href }) => (
          <Button asChild key={value} size="sm" variant={value === view ? "secondary" : "outline"}>
            <Link to={href} aria-current={value === view ? "page" : undefined}>{label}</Link>
          </Button>
        ))}
      </nav>
      {(view === "email" || visited.has("email")) && <div hidden={view !== "email"}><EmailNotifications onDelivery={refreshHistory} /></div>}
      {(view === "push" || visited.has("push")) && <div hidden={view !== "push"}><BrowserPushSection active={view === "push"} onDelivery={refreshHistory} /></div>}
      {view === "history" && <NotificationHistory />}
    </Stack>
  );
}
