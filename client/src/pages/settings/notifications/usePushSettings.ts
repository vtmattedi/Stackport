import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../../api/client";
import type { PushBrowser, PushConfig, PushStatus } from "../../../api/types";
import { browserPushPermission, reconcileBrowserPush, type BrowserPushState } from "../../../lib/pushNotifications";

const EMPTY_BROWSER: BrowserPushState = { id: null, local: false, registered: false, keyMismatch: false, removalPending: false };

/** The saved push settings with the edits on top, and what is known about this browser and the others. */
export function usePushSettings() {
  const [saved, setSaved] = useState<PushConfig | null>(null);
  const [draft, setDraft] = useState<PushConfig | null>(null);
  const [browsers, setBrowsers] = useState<PushBrowser[]>([]);
  const [permission, setPermission] = useState(browserPushPermission);
  const [here, setHere] = useState<BrowserPushState>(EMPTY_BROWSER);
  const [status, setStatus] = useState<PushStatus | null>(null);
  const [loadError, setLoadError] = useState("");
  const [browserError, setBrowserError] = useState("");
  const publicKey = useRef<string | null>(null);

  const refreshBrowsers = useCallback(async () => {
    setPermission(browserPushPermission());
    try {
      setBrowsers(await api.listPushBrowsers());
      setHere(publicKey.current ? await reconcileBrowserPush(publicKey.current) : EMPTY_BROWSER);
      setBrowserError("");
    } catch (error) {
      setBrowserError(error instanceof Error ? error.message : "The list of devices could not be read.");
    }
  }, []);
  const refreshStatus = useCallback(() => api.getPushStatus().then(setStatus, () => setStatus(null)), []);

  const load = useCallback(async () => {
    setLoadError("");
    try {
      const config = await api.getPushConfig();
      publicKey.current = config.vapidPublicKey;
      setSaved(config);
      setDraft(config);
      await refreshBrowsers();
    } catch (error) { setLoadError(error instanceof Error ? error.message : "The push settings could not be read."); }
  }, [refreshBrowsers]);

  useEffect(() => {
    void load();
    void refreshStatus();
    // Permission can change in the browser's own settings while this page is open.
    const refresh = () => { if (publicKey.current) void refreshBrowsers(); void refreshStatus(); };
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refreshStatus, 10_000);
    return () => { window.removeEventListener("focus", refresh); window.clearInterval(timer); };
  }, [load, refreshBrowsers, refreshStatus]);

  const thisBrowser = browsers.find((browser) => browser.id === here.id);
  const changed = JSON.stringify(draft) !== JSON.stringify(saved);
  return {
    saved, draft, setDraft, changed, browsers, thisBrowser, here, permission, status, loadError, browserError, load, refreshBrowsers,
    registered: !!thisBrowser && here.registered,
    identityError: status?.identityError ?? saved?.identityError,
    problem: draft?.enabled && !draft.subject.trim() ? "Push needs a contact address." : null,
    discard: () => setDraft(saved),
    save: async () => {
      if (!draft) return;
      const { enabled, subject, events } = draft;
      const config = await api.updatePushConfig({ enabled, subject, events });
      publicKey.current = config.vapidPublicKey;
      setSaved(config);
      setDraft(config);
      void refreshStatus();
    },
  };
}
export type PushSettings = ReturnType<typeof usePushSettings>;
