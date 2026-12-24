/// <reference lib="webworker" />
import { clientsClaim, setCacheNameDetails } from "workbox-core";
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from "workbox-precaching";
import { NavigationRoute, registerRoute } from "workbox-routing";

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: { url: string; revision?: string | null }[] };
declare const __APP_VERSION__: string;

setCacheNameDetails({ prefix: "stackport-client", suffix: __APP_VERSION__ });
// Register before the precache route so a visit to "/" also goes to the network.
registerRoute(new NavigationRoute(async (options) => {
  try {
    return await fetch(options.request, { cache: "no-cache" });
  } catch {
    return createHandlerBoundToURL("/index.html")(options);
  }
}, {
  // MCP OAuth starts with a browser navigation to /authorize. Serving the SPA
  // there would skip the server redirect to the consent screen.
  denylist: [
    /^\/(?:api|mcp|health|oauth|\.well-known)(?:[/?]|$)/,
    /^\/(?:authorize|register|token|revoke)(?:[/?]|$)/,
  ],
}));
precacheAndRoute(self.__WB_MANIFEST, { directoryIndex: "", cleanURLs: false });
cleanupOutdatedCaches();
self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") void self.skipWaiting();
});
clientsClaim();

function internalUrl(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return "/";
  try {
    const url = new URL(value, self.location.origin);
    return url.origin === self.location.origin ? `${url.pathname}${url.search}${url.hash}` : "/";
  } catch { return "/"; }
}

self.addEventListener("push", (event) => {
  let payload: Record<string, unknown> = {};
  try {
    const data: unknown = event.data?.json();
    if (data && typeof data === "object") payload = data as Record<string, unknown>;
  } catch { /* Still show a generic notification for a malformed/empty message. */ }
  event.waitUntil(self.registration.showNotification(
    typeof payload["title"] === "string" ? payload["title"].slice(0, 160) : "Stackport alert",
    { body: typeof payload["body"] === "string" ? payload["body"].slice(0, 500) : "Open Stackport for details.",
      icon: "/pwa-192x192.png", badge: "/badge-96x96.png",
      tag: payload["version"] === 1 && typeof payload["eventKey"] === "string"
        ? payload["eventKey"].slice(0, 220)
        : typeof payload["tag"] === "string" ? payload["tag"].slice(0, 220) : undefined,
      data: { url: internalUrl(payload["url"]) } },
  ));
});

/** Asks a running app to go there itself. False when it does not answer, as on the sign-in page. */
function openInApp(client: WindowClient, url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const finish = (answered: boolean) => { clearTimeout(timer); channel.port1.close(); resolve(answered); };
    const timer = setTimeout(() => finish(false), 1_000);
    channel.port1.onmessage = () => finish(true);
    client.postMessage({ type: "OPEN_URL", url }, [channel.port2]);
  });
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = internalUrl((event.notification.data as { url?: unknown } | undefined)?.url);
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if (new URL(client.url).origin !== self.location.origin) continue;
      try {
        await client.focus();
        if (!await openInApp(client, url)) await client.navigate(url);
        return;
      } catch { /* Try another window, or open one below. */ }
    }
    await self.clients.openWindow(url);
  })());
});
