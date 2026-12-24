import { useCallback, useEffect, useRef, useState } from "react";
import { useUnsavedChanges } from "../../components/UnsavedChanges";
import { Bell, Loader, RefreshCw, Save, Send, Trash2 } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "../../api/client";
import type { PushBrowser, PushConfig, PushEventType, PushStatus, PushTestResult } from "../../api/types";
import { useConfirm } from "../../components/ConfirmDialog";
import { Disclosure } from "../../components/Disclosure";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { CheckRow, Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Stack } from "../../components/ui/stack";
import { Switch } from "../../components/ui/switch";
import { Hint } from "../../components/ui/text";
import { browserPushPermission, disableBrowserPush, enableBrowserPush, reconcileBrowserPush, type BrowserPushState } from "../../lib/pushNotifications";
import { formatShortDateTime } from "../../lib/format";

const EVENTS: { type: PushEventType; label: string }[] = [
  { type: "health_check", label: "Project health check failed" },
  { type: "deploy_blocked", label: "Automatic deployment blocked" },
  { type: "deploy_unhealthy", label: "Deployment failed its health check" },
  { type: "rollback_failed", label: "Automatic rollback failed" },
  { type: "rollback_recovered", label: "Automatic rollback restored service" },
  { type: "system_update_failed", label: "Stackport update failed" },
  { type: "backup_failed", label: "Backup or offsite upload failed" },
  { type: "hostinger_traffic_quota", label: "Hostinger VPS traffic quota" },
  { type: "certificate_expiring", label: "A certificate is about to expire" },
  { type: "certificate_renewal_failed", label: "Certificate renewal failed" },
];

const EMPTY_BROWSER: BrowserPushState = { id: null, local: false, registered: false, keyMismatch: false, removalPending: false };
type Feedback = { message: string; error?: boolean };
type TestTarget = "current" | "all" | number;
type TestFeedback = { target: TestTarget; result?: PushTestResult; error?: string };

function Message({ feedback }: { feedback: Feedback | null }) {
  if (!feedback) return null;
  return feedback.error ? <Alert variant="destructive"><AlertDescription>{feedback.message}</AlertDescription></Alert>
    : <Hint role="status">{feedback.message}</Hint>;
}

export default function BrowserPushSection({ active, onDelivery }: { active: boolean; onDelivery: () => void }) {
  const confirm = useConfirm();
  const [saved, setSaved] = useState<PushConfig | null>(null);
  const [draft, setDraft] = useState<PushConfig | null>(null);
  const [browsers, setBrowsers] = useState<PushBrowser[]>([]);
  const [permission, setPermission] = useState(browserPushPermission);
  const [browserState, setBrowserState] = useState<BrowserPushState>(EMPTY_BROWSER);
  const [status, setStatus] = useState<PushStatus | null>(null);
  const [statusError, setStatusError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [browserError, setBrowserError] = useState("");
  const publicKey = useRef<string | null>(null);
  const [label, setLabel] = useState("This browser");
  const [busy, setBusy] = useState(false);
  const [settingsFeedback, setSettingsFeedback] = useState<Feedback | null>(null);
  const [browserFeedback, setBrowserFeedback] = useState<Feedback | null>(null);
  const [test, setTest] = useState<TestFeedback | null>(null);

  const refreshBrowsers = useCallback(async () => {
    setPermission(browserPushPermission());
    try {
      const rows = await api.listPushBrowsers();
      setBrowsers(rows);
      const local = publicKey.current ? await reconcileBrowserPush(publicKey.current) : EMPTY_BROWSER;
      setBrowserState(local);
      setBrowserError("");
      return rows.find((row) => row.id === local.id);
    } catch (error) {
      setBrowserError(error instanceof Error ? error.message : "Could not refresh browser registrations.");
      return undefined;
    }
  }, []);

  const refreshWorker = useCallback(async () => {
    try {
      setStatus(await api.getPushStatus());
      setStatusError("");
    } catch (error) {
      setStatusError(error instanceof Error ? error.message : "Push delivery status is unavailable.");
    }
  }, []);

  const load = useCallback(async () => {
    setLoadError("");
    try {
      const config = await api.getPushConfig();
      publicKey.current = config.vapidPublicKey;
      setSaved(config);
      setDraft(config);
      const current = await refreshBrowsers();
      if (current) setLabel(current.label);
    } catch (error) { setLoadError(error instanceof Error ? error.message : "Could not load browser push settings."); }
  }, [refreshBrowsers]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!active) return;
    const refresh = () => {
      if (publicKey.current) void refreshBrowsers();
      void refreshWorker();
    };
    refresh();
    window.addEventListener("focus", refresh);
    const timer = window.setInterval(refreshWorker, 5_000);
    return () => {
      window.removeEventListener("focus", refresh);
      window.clearInterval(timer);
    };
  }, [active, refreshBrowsers, refreshWorker]);

  const currentId = browserState.id;
  const thisBrowser = browsers.find((browser) => browser.id === currentId);
  const registered = !!thisBrowser && browserState.registered;
  const changed = JSON.stringify(draft) !== JSON.stringify(saved);
  useUnsavedChanges(changed);
  const identityError = status?.identityError ?? saved?.identityError;
  const testBlocked = !saved?.enabled || changed || !!identityError;
  const enrollmentBlocked = testBlocked || browserState.removalPending || permission === "unsupported" || permission === "denied";

  async function save() {
    if (!draft || !changed || busy) return;
    setBusy(true);
    setSettingsFeedback(null);
    try {
      const { enabled, subject, events } = draft;
      const config = await api.updatePushConfig({ enabled, subject, events });
      publicKey.current = config.vapidPublicKey;
      setSaved(config);
      setDraft(config);
      setSettingsFeedback({ message: "Browser push settings saved." });
      void refreshWorker();
    } catch (error) {
      setSettingsFeedback({ message: error instanceof Error ? error.message : "Could not save browser push settings.", error: true });
    } finally { setBusy(false); }
  }

  async function enable() {
    if (!saved || enrollmentBlocked || busy) return;
    setBusy(true);
    setBrowserFeedback(null);
    try {
      // Keep this call before any other await: the browser prompt needs a click.
      await enableBrowserPush(saved.vapidPublicKey, label);
      await refreshBrowsers();
      setBrowserFeedback({ message: "This browser is registered for push alerts." });
    } catch (error) {
      setBrowserFeedback({ message: error instanceof Error ? error.message : "Could not register this browser.", error: true });
    } finally { setPermission(browserPushPermission()); setBusy(false); }
  }

  async function remove(id: number, browserLabel: string, finish = false) {
    if (busy) return;
    setBusy(true);
    setBrowserFeedback(null);
    try {
      if (!finish && !(await confirm({
        title: "Remove " + browserLabel + "?",
        description: "Stackport stops sending push alerts to this browser.",
        confirmLabel: "Remove browser", destructive: true,
      }))) return;
      await disableBrowserPush(id);
      await refreshBrowsers();
      setBrowserFeedback({ message: "Browser removed." });
    } catch (error) {
      setBrowserFeedback({ message: error instanceof Error ? error.message : "Could not remove the browser.", error: true });
      await refreshBrowsers();
    } finally { setBusy(false); }
  }

  async function sendTest(target: TestTarget, id?: number) {
    if (busy || testBlocked || (target !== "all" && id === undefined)) return;
    setBusy(true);
    setTest(null);
    try {
      setTest({ target, result: await api.testPush(id) });
      await refreshBrowsers();
    } catch (error) {
      setTest({ target, error: error instanceof Error ? error.message : "Could not send a test push." });
    } finally { setBusy(false); onDelivery(); }
  }

  function testResult(target: TestTarget) {
    if (test?.target !== target) return null;
    return <div role="status" className="grid gap-1 text-sm wrap-anywhere">
      {test.error ? <Hint className="text-destructive">{test.error}</Hint> : test.result?.results.length ? (
        <ul>{test.result.results.map((row) => (
          <li key={row.id}>{row.label} · {row.ok ? "Accepted by push service" : row.error ?? "Submission failed"}</li>
        ))}</ul>
      ) : <Hint>No browser received a test submission.</Hint>}
      <Link className="ext-link text-xs" to="/settings/notifications?view=history&channel=web_push">View browser push deliveries</Link>
    </div>;
  }

  if (!draft) return <section className="card">
    {loadError ? <div className="form-actions"><Hint role="alert">{loadError}</Hint><Button variant="outline" size="sm" onClick={() => void load()}>Retry</Button></div>
      : <Hint role="status">Loading browser push settings…</Hint>}
  </section>;

  return <Stack gap={4}>
    <section id="push-settings" className="card" aria-labelledby="push-settings-heading">
      <h3 id="push-settings-heading" className="card-title"><Bell size={14} />Browser push settings</h3>
      <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <CheckRow title="Enable browser push" hint={saved?.enabled ? "Push alerts are on." : "Push alerts are off."}
          control={<Switch checked={draft.enabled} disabled={busy} onCheckedChange={(enabled) => setDraft({ ...draft, enabled })} />} />
        {identityError && <Alert variant="destructive"><AlertDescription>{identityError}</AlertDescription></Alert>}
        <Field label="Contact email or HTTPS URL" htmlFor="push-contact" hint="Push services use this contact when reporting delivery problems.">
          <Input id="push-contact" maxLength={300} value={draft.subject} disabled={busy} required={draft.enabled}
            onChange={(event) => setDraft({ ...draft, subject: event.target.value })} placeholder="you@example.com" />
        </Field>
        <Disclosure title="Push events" meta={Object.values(draft.events).filter(Boolean).length + " enabled"}>
          <fieldset disabled={busy} className="form-fields min-w-0">
            <legend className="sr-only">Send push alerts when</legend>
            {EVENTS.map(({ type, label: eventLabel }) => <CheckRow key={type} title={eventLabel}
              control={<Switch checked={draft.events[type]} disabled={busy}
                onCheckedChange={(enabled) => setDraft({ ...draft, events: { ...draft.events, [type]: enabled } })} />} />)}
          </fieldset>
        </Disclosure>
        <div className="form-actions"><Button type="submit" size="sm" disabled={busy || !changed}>
          {busy ? <Loader size={13} className="spin" /> : <Save size={13} />} Save push settings
        </Button>{changed && <Hint>Unsaved changes</Hint>}</div>
        <Message feedback={settingsFeedback} />
      </form>
    </section>

    <section className="card grid gap-3" aria-labelledby="push-browser-heading">
      <h3 id="push-browser-heading" className="card-title">This browser</h3>
      <Hint role="status">{permission === "unsupported" ? "Browser push is unavailable here. Open Stackport over HTTPS in a browser with Web Push support."
        : permission === "denied" ? "Notifications are blocked. Allow notifications in your browser's site settings, then refresh."
          : registered ? "Registered for browser push." : permission === "default"
            ? "Unregistered. Enable this browser to request notification permission." : "Notification permission granted. This browser is unregistered."}</Hint>
      {browserError && <Hint role="alert">{browserError}</Hint>}
      {browserState.keyMismatch && <Hint role="alert">The saved signing key changed. Replace this browser's subscription to reconnect.</Hint>}
      {browserState.local && !registered && !browserState.keyMismatch && !browserState.removalPending &&
        <Hint>Your browser has a local subscription. Restore its registration in Stackport.</Hint>}
      {browserState.removalPending && <Hint role="alert">Server alerts are off for this browser. Finish disabling to remove the local subscription.</Hint>}
      {changed ? <Hint><a href="#push-settings" className="ext-link">Save push settings</a> before registering this browser or sending a test.</Hint>
        : !saved?.enabled && <Hint><a href="#push-settings" className="ext-link">Enable and save browser push</a> to register a browser.</Hint>}
      {permission !== "unsupported" && <Field label="Browser name" htmlFor="push-browser-name">
        <Input id="push-browser-name" value={label} maxLength={100} disabled={busy} onChange={(event) => setLabel(event.target.value)} placeholder="Work laptop" />
      </Field>}
      <div className="form-actions">
        {permission !== "unsupported" && <Button type="button" size="sm" disabled={busy || enrollmentBlocked} onClick={() => void enable()}>
          {browserState.keyMismatch ? "Replace browser subscription" : registered ? "Update this browser"
            : browserState.local ? "Restore browser registration" : "Enable on this browser"}
        </Button>}
        {browserState.removalPending && currentId !== null ? <Button type="button" size="sm" variant="outline" disabled={busy}
          onClick={() => void remove(currentId, "this browser", true)}>Finish disabling this browser</Button>
          : thisBrowser && <Button type="button" size="sm" variant="outline" disabled={busy}
            onClick={() => void remove(thisBrowser.id, thisBrowser.label)}>Disable this browser</Button>}
        {permission !== "unsupported" && <Button type="button" size="sm" variant="outline" disabled={busy || testBlocked || !registered || permission !== "granted"}
          onClick={() => void sendTest("current", thisBrowser?.id)}><Send size={13} /> Test this browser</Button>}
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void refreshBrowsers()}>
          <RefreshCw size={13} /> Refresh browsers
        </Button>
      </div>
      <Message feedback={browserFeedback} />
      {testResult("current")}
    </section>

    <section className="card grid gap-3" aria-labelledby="registered-browsers-heading">
      <h3 id="registered-browsers-heading" className="card-title">Registered browsers</h3>
      {!browsers.length ? <Hint>No browsers registered yet.</Hint> : <>
        <div className="form-actions"><Button size="sm" type="button" variant="outline" disabled={busy || testBlocked} onClick={() => void sendTest("all")}>
          <Send size={13} /> Test all browsers
        </Button></div>
        {testResult("all")}
        <ul className="grid gap-2">
          {browsers.map((browser) => <li key={browser.id} className="grid gap-2 rounded border border-border p-3 wrap-anywhere">
            <strong className="text-sm">{browser.label}{browser.id === thisBrowser?.id ? " · This browser" : ""}</strong>
            <Hint>Last acceptance {browser.lastSuccessAt ? formatShortDateTime(browser.lastSuccessAt) : "never"}</Hint>
            {browser.lastFailureAt && <Hint>Last failure {formatShortDateTime(browser.lastFailureAt)}</Hint>}
            {browser.id !== thisBrowser?.id && <div className="form-actions">
              <Button type="button" variant="outline" size="sm" disabled={busy || testBlocked} onClick={() => void sendTest(browser.id, browser.id)}
                aria-label={"Test " + browser.label}><Send size={12} /> Test</Button>
              <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void remove(browser.id, browser.label)}
                aria-label={"Remove " + browser.label}><Trash2 size={12} /> Remove</Button>
            </div>}
            {testResult(browser.id)}
          </li>)}
        </ul>
      </>}
      {test?.target === "all" && !browsers.length && testResult("all")}
      {typeof test?.target === "number" && !browsers.some(({ id }) => id === test.target) && testResult(test.target)}
    </section>

    {(status || statusError) && <Disclosure title="Push delivery status" meta={status?.queueWarning || statusError ? "Needs attention" : undefined}>
      <Stack gap={2}>
        {statusError && <Hint role="alert">{statusError}</Hint>}
        {status && <>
          <Hint>{status.pending} pending · {status.retrying} retrying · {status.leased} in progress</Hint>
          <Hint>{status.permanentFailures24h} permanent failures in the last 24 hours</Hint>
          {status.oldestPendingAgeSeconds !== null && <Hint>Oldest pending alert {status.oldestPendingAgeSeconds}s</Hint>}
          {status.lastWorkerPollAt && <Hint>Last worker check {formatShortDateTime(status.lastWorkerPollAt)}</Hint>}
          {status.lastSuccessfulAcceptanceAt && <Hint>Last provider acceptance {formatShortDateTime(status.lastSuccessfulAcceptanceAt)}</Hint>}
          {status.queueWarning && <Hint role="alert">{status.queueWarning}</Hint>}
        </>}
        <Link className="ext-link text-sm" to="/settings/notifications?view=history&channel=web_push">View browser push deliveries</Link>
      </Stack>
    </Disclosure>}
  </Stack>;
}
