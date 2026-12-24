import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Loader } from "lucide-react";
import { AppSelect } from "../components/AppSelect";
import { Button } from "../components/ui/button";
import { Field } from "../components/ui/field";
import { api } from "../api/client";
import type { OAuthRequestInfo } from "../api/types";
import { notify } from "../lib/notify";
import settings from "./project/settings/Settings.module.scss";
import { SwitchRow } from "./project/settings/parts";

const ALL_PROJECTS = "";

/** Where an MCP client sends the admin to approve it (OAuth, server: modules/identity/oauth). The admin chooses what the client may do; the client cannot ask for more. */
export default function OAuthConsent() {
  const [params] = useSearchParams();
  const requestId = params.get("request") ?? "";
  const [info, setInfo] = useState<OAuthRequestInfo | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [access, setAccess] = useState("read");
  const [logs, setLogs] = useState(false);
  const [actionLogs, setActionLogs] = useState(false);
  const [group, setGroup] = useState(ALL_PROJECTS);
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);
  const [recognised, setRecognised] = useState(false);

  useEffect(() => {
    if (!requestId) { setProblem("This page is opened by an assistant such as Claude Code. Start the connection there."); return; }
    let live = true;
    api.getOAuthRequest(requestId)
      .then((result) => { if (live) setInfo(result); })
      .catch((err) => { if (live) setProblem(err instanceof Error ? err.message : "The request could not be loaded."); });
    return () => { live = false; };
  }, [requestId]);

  async function answer(kind: "approve" | "deny") {
    setBusy(kind);
    try {
      const { redirectUrl } = kind === "approve"
        ? await api.approveOAuthRequest(requestId, { scope: access === "write" ? "write" : "read", logs, actionLogs, projectGroup: (access === "write" || logs || actionLogs) && group !== ALL_PROJECTS ? group : null, ...(info && !info.local ? { confirmHost: info.redirectHost } : {}) })
        : await api.denyOAuthRequest(requestId);
      // Back to the client, which finishes the exchange. Never follow anything that is not https, a local address or an app link.
      if (/^(?:javascript|data|vbscript|file|blob):/i.test(redirectUrl.trim())) throw new Error("The client's redirect address is not allowed.");
      window.location.assign(redirectUrl);
    } catch (err) {
      notify.error(err, kind === "approve" ? "The connection was not made" : "The refusal was not sent");
      setBusy(null);
    }
  }

  const limited = access === "write" || logs || actionLogs;
  return (
    <main className="main">
      <div className="mx-auto grid max-w-[600px] gap-5 md:py-8">
        <header><h1 className="text-xl font-semibold">{info ? `Let ${info.clientName} use this server?` : "Connect an assistant"}</h1>
          {info && <p className="mt-1 text-[15px] text-[var(--dim)]">Approve only if you started this a moment ago. You can end it any time under <Link className="ext-link" to="/settings/api#access">Settings</Link>.</p>}</header>
        {!info ? <p role={problem ? "alert" : "status"} className="text-[15px] text-[var(--dim)]">{problem ?? "Loading…"}</p> : <>
          <div className={settings.card}>
            <p className="text-[15px]">{info.local ? "It runs on the computer you are using." : <>Your approval is sent to <strong className="wrap-anywhere">{info.redirectHost}</strong>.</>}</p>
            <p className="text-sm text-[var(--dim)]">The name is what the app calls itself. Nobody checked it.</p>
            <code className="text-[13px] break-all text-[var(--dim)]">{info.redirectUri}</code>
          </div>
          <div className={settings.card}>
            <SwitchRow title="Change projects" hint="Deploy, restart, edit settings. Off means it only reads, including the names of variables." checked={access === "write"} onChange={(on) => setAccess(on ? "write" : "read")} />
            <SwitchRow title="Read container logs" hint="Apps sometimes print private data in them." checked={logs} onChange={setLogs} />
            <SwitchRow title="Read deploy logs" hint="Build output can hold private data." checked={actionLogs} onChange={setActionLogs} />
            {limited && info.groups.length > 0 && <Field label="Which projects it may change or read logs of" htmlFor="oauth-client-group" hint="It can always see the list of projects and the server's state.">
              <AppSelect id="oauth-client-group" value={group} onValueChange={setGroup} options={[{ value: ALL_PROJECTS, label: "All projects" }, ...info.groups.map((name) => ({ value: name, label: `Only ${name}` }))]} />
            </Field>}
            {!info.local && <SwitchRow title={<>I know {info.redirectHost} and started this</>} checked={recognised} onChange={setRecognised} />}
          </div>
          <div className="flex flex-wrap gap-2 max-md:[&>*]:flex-1">
            <Button type="button" size="lg" disabled={busy !== null || (!info.local && !recognised)} onClick={() => void answer("approve")}>{busy === "approve" && <Loader size={15} className="spin" />}Allow</Button>
            <Button type="button" size="lg" variant="outline" disabled={busy !== null} onClick={() => void answer("deny")}>Refuse</Button>
          </div>
        </>}
      </div>
    </main>
  );
}
