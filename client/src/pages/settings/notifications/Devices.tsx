import { useState } from "react";
import { BellRing, Loader, MoreHorizontal, Send, Trash2 } from "lucide-react";
import { api } from "../../../api/client";
import type { PushBrowser } from "../../../api/types";
import { useConfirm } from "../../../components/ConfirmDialog";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Menu, MenuItem } from "../../../components/ui/menu";
import { formatTimeAgo } from "../../../lib/format";
import { notify } from "../../../lib/notify";
import { disableBrowserPush, enableBrowserPush } from "../../../lib/pushNotifications";
import parts from "../parts.module.scss";
import type { PushSettings } from "./usePushSettings";

function guessName(): string {
  const agent = navigator.userAgent;
  const device = /Android/.test(agent) ? "Android phone" : /iPhone|iPad/.test(agent) ? "iPhone" : /Mac/.test(agent) ? "Mac" : /Windows/.test(agent) ? "Windows PC" : "Computer";
  return `${device}, ${/Edg\//.test(agent) ? "Edge" : /Firefox\//.test(agent) ? "Firefox" : /Chrome\//.test(agent) ? "Chrome" : "browser"}`;
}

/** The phones and browsers that get push alerts, starting with the one in hand. */
export function Devices({ push, onDelivery }: { push: PushSettings; onDelivery: () => void }) {
  const confirm = useConfirm();
  const { saved, changed, permission, here, thisBrowser, registered, identityError, browsers } = push;
  const [name, setName] = useState(guessName);
  const [busy, setBusy] = useState<string | null>(null);
  const blocked = !saved?.enabled || changed || !!identityError;

  async function run(key: string, failed: string, work: () => Promise<void>) {
    if (busy) return;
    setBusy(key);
    try { await work(); }
    catch (error) { notify.error(error, failed); }
    finally { await push.refreshBrowsers(); setBusy(null); }
  }
  // The browser only shows its question right after a press, so nothing may be awaited before this call.
  const enable = () => run("enable", "This device was not added", async () => {
    if (!saved) return;
    await enableBrowserPush(saved.vapidPublicKey, thisBrowser?.label ?? name);
    notify.success("This device gets alerts now.");
  });
  async function remove(id: number, label: string, finish = false) {
    if (!finish && !(await confirm({ title: `Stop alerts on ${label}?`, description: "You can add it again from that device.", confirmLabel: "Stop alerts", destructive: true }))) return;
    await run(`remove-${id}`, "The device was not removed", async () => { await disableBrowserPush(id); });
  }
  const test = (id?: number) => run("test", "The test was not sent", async () => {
    const { results } = await api.testPush(id);
    onDelivery();
    const failed = results.filter((row) => !row.ok);
    if (failed.length) throw new Error(failed.map((row) => `${row.label}: ${row.error ?? "not accepted"}`).join("; "));
    if (!results.length) throw new Error("No device received it.");
    notify.success(results.length === 1 ? "Test sent. It should appear in a moment." : `Test sent to ${results.length} devices.`);
  });

  const why = permission === "unsupported" ? "This browser cannot show alerts here. Open Stackport over HTTPS; on an iPhone, add it to the home screen first."
    : permission === "denied" ? "Notifications are blocked for this site. Allow them in the browser's site settings, then come back."
    : identityError ? identityError
    : changed ? "Save the changes first." : !saved?.enabled ? "Turn push on above first."
    : here.removalPending ? "Alerts are off, but this browser still has to let go of its subscription."
    : here.keyMismatch ? "The server's signing key changed, so this device has to be added again."
    : "Alerts appear here even when Stackport is closed.";
  const others = browsers.filter((browser) => browser.id !== thisBrowser?.id);
  const seen = (browser: PushBrowser) => browser.lastFailureAt && (!browser.lastSuccessAt || browser.lastFailureAt > browser.lastSuccessAt)
    ? `Last alert failed ${formatTimeAgo(browser.lastFailureAt)}` : browser.lastSuccessAt ? `Last alert ${formatTimeAgo(browser.lastSuccessAt)}` : "No alert sent yet";

  return (
    <>
      <ul className={parts.list}>
        <li className={parts.row}>
          <span>{registered ? thisBrowser?.label : "This device"}{registered && <span className={parts.tag}>This device</span>}</span>
          <span>{registered && thisBrowser ? seen(thisBrowser) : why}</span>
          <span className={parts.tools}>
            {here.removalPending && here.id !== null ? <Button type="button" variant="outline" disabled={!!busy} onClick={() => void remove(here.id!, "this device", true)}>Finish</Button>
              : registered && thisBrowser ? <>
                <Button type="button" variant="outline" size="sm" disabled={!!busy || blocked} onClick={() => void test(thisBrowser.id)}>{busy === "test" ? <Loader size={14} className="spin" /> : <Send size={14} />}Test</Button>
                <Button type="button" variant="ghost" size="icon" aria-label="Stop alerts on this device" title="Stop alerts here" disabled={!!busy} onClick={() => void remove(thisBrowser.id, thisBrowser.label)}><Trash2 size={15} /></Button>
              </> : permission !== "unsupported" && <Button type="button" disabled={!!busy || blocked || permission === "denied"} onClick={() => void enable()}>{busy === "enable" ? <Loader size={14} className="spin" /> : <BellRing size={14} />}Get alerts here</Button>}
          </span>
          {!registered && !blocked && permission !== "unsupported" && permission !== "denied" && !here.removalPending && (
            <span className="col-span-full max-w-sm"><Input aria-label="Name for this device" value={name} maxLength={100} onChange={(event) => setName(event.target.value)} /></span>
          )}
        </li>
        {others.map((browser) => (
          <li key={browser.id} className={parts.row}>
            <span>{browser.label}</span><span>{seen(browser)}</span>
            <span className={parts.tools}><Menu label={`Actions for ${browser.label}`} trigger={<Button type="button" variant="ghost" size="icon" aria-label={`Actions for ${browser.label}`}><MoreHorizontal size={17} /></Button>}>
              <MenuItem disabled={!!busy || blocked} onSelect={() => void test(browser.id)}><Send size={15} />Send a test</MenuItem>
              <MenuItem danger disabled={!!busy} onSelect={() => void remove(browser.id, browser.label)}><Trash2 size={15} />Stop alerts there</MenuItem>
            </Menu></span>
          </li>
        ))}
      </ul>
      {push.browserError && <p role="alert" className="text-sm text-destructive">{push.browserError}</p>}
    </>
  );
}
