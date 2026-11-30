declare const __DEPLOY_COMMIT__: string;

const POLL_MS = 60_000;
const MAX_RETRY_MS = 5 * 60_000;
let retryDelay = 5_000;
let checking = false;
let registration: ServiceWorkerRegistration | undefined;
let retryTimer: number | undefined;
let reloadPending = false;
let updateBlockers = 0;

// Other UI flows can dispatch this event when it becomes safe to reload.
// A pending terminal or destructive operation must not be interrupted.
const RELOAD_SAFE_EVENT = "stackport:pwa-reload-safe";

function isBusy(): boolean {
  return updateBlockers > 0 || document.querySelector('[data-pwa-update-blocker="true"]') !== null;
}

export async function withoutPwaReload<T>(operation: () => Promise<T>): Promise<T> {
  updateBlockers++;
  try { return await operation(); }
  finally {
    updateBlockers--;
    if (!updateBlockers) applyUpdate();
  }
}

function applyUpdate(): void {
  const waiting = registration?.active ? registration.waiting : null;
  if (!reloadPending && !waiting) return;
  if (isBusy()) {
    window.dispatchEvent(new CustomEvent("stackport:pwa-update-pending"));
    return;
  }
  if (reloadPending) {
    reloadPending = false;
    window.location.reload();
  } else {
    waiting?.postMessage({ type: "SKIP_WAITING" });
  }
}

async function checkForUpdate(): Promise<void> {
  if (!registration || checking || !navigator.onLine) return;
  applyUpdate();
  checking = true;
  try {
    // Check the worker bytes even if the deploy marker is missing or unchanged.
    await registration.update();
    applyUpdate();
    retryDelay = 5_000;
    if (retryTimer !== undefined) window.clearTimeout(retryTimer);
    retryTimer = undefined;
  } catch {
    if (retryTimer === undefined) {
      retryTimer = window.setTimeout(() => {
        retryTimer = undefined;
        void checkForUpdate();
      }, retryDelay);
      retryDelay = Math.min(retryDelay * 2, MAX_RETRY_MS);
    }
  } finally {
    checking = false;
  }
}

export function recoverStaleAssets(): void {
  window.addEventListener("vite:preloadError", (event) => {
    if (!navigator.onLine || isBusy()) return;
    try {
      const key = "stackport_preload_reload";
      if (sessionStorage.getItem(key) === __DEPLOY_COMMIT__) return;
      sessionStorage.setItem(key, __DEPLOY_COMMIT__);
    } catch { return; }
    event.preventDefault();
    window.location.reload();
  });
}

export function registerPwa(): void {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  const serviceWorker = navigator.serviceWorker;
  let controller = serviceWorker.controller;
  serviceWorker.addEventListener("controllerchange", () => {
    const previous = controller;
    controller = serviceWorker.controller;
    // The first installation claims the page without needing a reload.
    if (!previous || !controller || previous === controller) return;
    reloadPending = true;
    applyUpdate();
  });
  window.addEventListener(RELOAD_SAFE_EVENT, applyUpdate);

  void serviceWorker.register("/sw.js", { updateViaCache: "none" }).then((registered) => {
    registration = registered;
    const observeInstall = () => {
      registered.installing?.addEventListener("statechange", applyUpdate);
      applyUpdate();
    };
    registered.addEventListener("updatefound", observeInstall);
    observeInstall();
    void checkForUpdate();
    window.setInterval(() => void checkForUpdate(), POLL_MS);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) void checkForUpdate();
    });
    window.addEventListener("pageshow", () => void checkForUpdate());
    window.addEventListener("online", () => void checkForUpdate());
  }).catch((error: unknown) => console.warn("Stackport service worker registration failed", error));
}
