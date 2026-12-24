import { useEffect } from "react";
import { useNavigate } from "react-router-dom";

/**
 * Opens what a tapped notification points to inside the running app. The service worker
 * reloads the window when nobody answers, which would lose unsaved edits and an open terminal.
 */
export function useNotificationLinks() {
  const navigate = useNavigate();
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const { serviceWorker } = navigator;
    const open = (event: MessageEvent) => {
      const message = event.data as { type?: unknown; url?: unknown } | null;
      if (message?.type !== "OPEN_URL" || typeof message.url !== "string" || !message.url.startsWith("/")) return;
      event.ports[0]?.postMessage(true);
      void navigate(message.url);
    };
    serviceWorker.addEventListener("message", open);
    return () => serviceWorker.removeEventListener("message", open);
  }, [navigate]);
}
