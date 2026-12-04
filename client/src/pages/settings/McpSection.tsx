import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Copy, KeyRound, Loader, Plus, Search, Unplug, Wrench } from "lucide-react";
import { AppSelect } from "../../components/AppSelect";
import { useConfirm } from "../../components/ConfirmDialog";
import { Disclosure } from "../../components/Disclosure";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { CheckRow, Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Stack } from "../../components/ui/stack";
import { Switch } from "../../components/ui/switch";
import { Hint, Prose } from "../../components/ui/text";
import { ApiTokenRow, copyText } from "../../components/ApiTokenRow";
import { api } from "../../api/client";
import type { ApiToken, McpToolInfo, OAuthConnection } from "../../api/types";
import { McpConnect } from "./McpConnect";
import { TimeAgo } from "../../components/TimeAgo";
import { useSystemSelector } from "../../context/SystemContext";
import { notify } from "../../lib/notify";
import mcp from "./McpSection.module.scss";

const EXPIRY_OPTIONS = [
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "365", label: "1 year" },
  { value: "never", label: "Never" },
];

const SCOPE_OPTIONS = [
  { value: "read", label: "Read only" },
  { value: "write", label: "Read and write" },
];

const ALL_PROJECTS = "";

function sameGroups(a: (string | null)[], b: (string | null)[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function accessLabel(token: Pick<ApiToken, "scopes" | "projectGroup">): string {
  const capabilities = [token.scopes.includes("write") ? "Read and write" : "Read only"];
  if (token.scopes.includes("logs")) capabilities.push("container logs");
  if (token.scopes.includes("action_logs")) capabilities.push("deployment logs");
  if (token.scopes.includes("dns_read")) capabilities.push("DNS read");
  if (token.scopes.includes("dns_write")) capabilities.push("DNS write");
  const where = token.projectGroup ? `group "${token.projectGroup}"` : token.scopes.includes("write") ? "all projects" : null;
  return capabilities.join(" · ") + (where ? ` · ${where}` : "");
}

/** Apps the admin approved through OAuth. Disconnecting ends the app's access straight away. */
function ConnectedApps() {
  const confirm = useConfirm();
  const [apps, setApps] = useState<OAuthConnection[] | null>(null);

  async function load() {
    try { setApps(await api.listOAuthConnections()); } catch (err) { notify.error(err, "Couldn't load connected apps"); setApps([]); }
  }
  useEffect(() => { void load(); }, []);

  async function disconnect(app: OAuthConnection) {
    const ok = await confirm({ title: `Disconnect "${app.clientName}"?`, description: "It loses access immediately and has to be approved again to reconnect.", confirmLabel: "Disconnect", destructive: true });
    if (!ok) return;
    try { await api.disconnectOAuthApp(app.id); notify.success("Disconnected."); void load(); } catch (err) { notify.error(err, "Couldn't disconnect"); }
  }

  return (
    <div className="card mb-0!">
      <div className="card-title"><Unplug size={13} />Connected apps</div>
      <Hint>OAuth access tokens last one hour. The client renews its connection when it refreshes. After 30 days without a refresh, the client needs approval again.</Hint>
      {apps === null ? (
        <Hint>Loading…</Hint>
      ) : apps.length === 0 ? (
        <Hint>No app has been connected with OAuth yet.</Hint>
      ) : (
        <ul>
          {apps.map((app) => (
            <li key={app.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div>
                <strong>{app.clientName}</strong>
                <div className="text-xs text-[var(--dim)]">{accessLabel(app)} · connected <TimeAgo ts={app.connectedAt} /></div>
              </div>
              <Button type="button" variant="outline" size="sm" onClick={() => void disconnect(app)}>Disconnect</Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type ToolFilter = "all" | McpToolInfo["scope"];
const TOOL_SCOPES = { read: "Read", write: "Write", logs: "Container logs", action_logs: "Deployment logs", dns_read: "DNS read", dns_write: "DNS write" } as const;

/** The tools the endpoint offers, read back from the server so the list is what a client really gets. Closed by default: it is reference material. */
function ToolExplorer() {
  const [tools, setTools] = useState<McpToolInfo[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ToolFilter>("all");

  useEffect(() => {
    let live = true;
    api.listMcpTools().then(({ tools: list }) => { if (live) setTools(list); }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, []);

  const needle = query.trim().toLowerCase();
  const shown = (tools ?? []).filter((tool) =>
    (filter === "all" || tool.scope === filter)
    && (!needle || `${tool.name} ${tool.title} ${tool.description}`.toLowerCase().includes(needle)));
  const toolScopes = Object.keys(TOOL_SCOPES) as McpToolInfo["scope"][];

  return (
    <Disclosure
      title={<span className="flex items-center gap-2"><Wrench size={13} />Tools a client gets</span>}
      meta={tools ? `${tools.length} tools` : failed ? "could not be loaded" : "loading…"}
    >
      <Stack gap={4}>
        <Hint>
          What a client sees on <span className="mono">/mcp</span> depends on its permissions. Container and deployment logs each require their own permission.
          Every write tool takes two calls: the first only says what would happen, and the change runs only when the second presents the confirmation it returned.
        </Hint>
        {failed ? (
          <div className={mcp.empty}>The tool list could not be loaded.</div>
        ) : !tools ? (
          <div className={mcp.empty}>Loading…</div>
        ) : (
          <>
            <div className={mcp.explorerBar} style={{ margin: 0 }}>
              <div className={mcp.explorerSearch} style={{ position: "relative" }}>
                <Search size={13} style={{ position: "absolute", left: 10, top: 11, color: "var(--dim)" }} />
                <Input type="text" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search tools" aria-label="Search tools" className="pl-8" />
              </div>
              <div className={mcp.filters} role="group" aria-label="Filter tools">
                {([["all", `All ${tools.length}`], ...toolScopes.map((scope) => [scope, `${TOOL_SCOPES[scope]} ${tools.filter((tool) => tool.scope === scope).length}`] as const)] as const).map(([value, label]) => (
                  <button key={value} type="button" className={mcp.filter} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>
                ))}
              </div>
            </div>
            {shown.length === 0 ? (
              <div className={mcp.empty}>No tool matches.</div>
            ) : (
              <div className={mcp.tools}>
                {shown.map((tool) => (
                  <Disclosure
                    key={tool.name}
                    title={(
                      <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                        <span className="font-mono text-[13px] break-all">{tool.name}</span>
                        <Badge variant="outline" className={tool.scope === "read" ? "border-[var(--success)] text-[var(--success)]" : "border-[var(--warning,#d29922)] text-[var(--warning,#d29922)]"}>{TOOL_SCOPES[tool.scope]}</Badge>
                        {tool.twoStep && <Badge variant="outline">two calls</Badge>}
                      </span>
                    )}
                  >
                    <Stack gap={3}>
                      <Prose>{tool.title}. {tool.description}</Prose>
                      {tool.parameters.length === 0 ? (
                        <span className={mcp.empty}>No parameters.</span>
                      ) : (
                        <div className={mcp.paramsWrap}>
                          <table className={mcp.params}>
                            <thead><tr><th>Parameter</th><th>Type</th><th>Description</th></tr></thead>
                            <tbody>
                              {tool.parameters.map((param) => (
                                <tr key={param.name}>
                                  <td>{param.name}{param.required ? <span title="required" style={{ color: "var(--warning, #d29922)" }}> *</span> : null}</td>
                                  <td className="mono">{param.type}</td>
                                  <td>{param.description}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </Stack>
                  </Disclosure>
                ))}
              </div>
            )}
          </>
        )}
      </Stack>
    </Disclosure>
  );
}

/** API tokens for the MCP endpoint at /mcp, and the tools they unlock. */
export default function McpSection() {
  const confirm = useConfirm();
  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [expiry, setExpiry] = useState("90");
  const [scope, setScope] = useState("read");
  const [logs, setLogs] = useState(false);
  const [actionLogs, setActionLogs] = useState(false);
  const [dnsRead, setDnsRead] = useState(false);
  const [dnsWrite, setDnsWrite] = useState(false);
  const [group, setGroup] = useState(ALL_PROJECTS);
  const groupNames = useSystemSelector((snap) => (snap.projects ?? []).map((project) => project.groupName), sameGroups);
  const groups = [...new Set(groupNames.filter((name): name is string => !!name))].sort((a, b) => a.localeCompare(b));
  const scoped = (scope === "write" || logs || actionLogs) && group !== ALL_PROJECTS;
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<{ token: string; name: string } | null>(null);

  const endpoint = `${window.location.origin}/mcp`;

  async function load() {
    try {
      // Live status tokens belong to the Live status page; this page is for the tokens that open /mcp.
      setTokens((await api.listApiTokens()).filter((token) => !token.scopes.includes("status")));
    } catch (err) {
      notify.error(err, "Couldn't load API tokens");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    try {
      if (!scoped && dnsRead && !(await confirm({ title: "Grant DNS read access?", description: "This token can read DNS records across enabled domains.", confirmLabel: "Grant DNS read" }))) return;
      if (!scoped && dnsWrite && !(await confirm({ title: "Grant DNS write access?", description: "Possible danger. Use with extreme care. This token can replace or delete DNS record sets on enabled domains.", confirmLabel: "Grant DNS write", destructive: true }))) return;
      const result = await api.createApiToken(
        name.trim(),
        expiry === "never" ? null : Number(expiry),
        scope === "write" ? "write" : "read",
        scoped ? group : null,
        logs,
        actionLogs,
        { dnsReadConfirmed: !scoped && dnsRead, dnsWriteConfirmed: !scoped && dnsWrite },
      );
      setCreated({ token: result.token, name: result.record.name });
      setName("");
      setDnsRead(false);
      setDnsWrite(false);
      void load();
    } catch (err) {
      notify.error(err, "Couldn't create the token");
    } finally {
      setCreating(false);
    }
  }

  async function revoke(token: ApiToken) {
    const ok = await confirm({
      title: `Revoke "${token.name}"?`,
      description: "Clients using this token lose access immediately. This can't be undone.",
      confirmLabel: "Revoke",
      destructive: true,
    });
    if (!ok) return;
    try {
      await api.revokeApiToken(token.id);
      notify.success("Token revoked.");
      void load();
    } catch (err) {
      notify.error(err, "Couldn't revoke the token");
    }
  }

  const command = created
    ? `claude mcp add --transport http stackport ${endpoint} --header "Authorization: Bearer ${created.token}"`
    : "";

  return (
    <Stack gap={4}>
      <McpConnect endpoint={endpoint} />
      <ConnectedApps />
      <div className="card mb-0!">
        <div className="card-title"><KeyRound size={13} />API tokens</div>
        <Stack gap={4}>
          <Stack gap={2}>
            <Prose>A token gives access to <span className="mono">{endpoint}</span>. It works with Claude Code, Codex and any client that can send a bearer header. Clients that sign in with OAuth, such as claude.ai connectors, need no token: see Connect a client above.</Prose>
            <Hint>
              Read tools can show env file paths and key names. Container and deployment logs can each be enabled separately. A <strong>read and write</strong> token can make changes in all projects or in its assigned group. Stackport records each change in the audit log.
            </Hint>
          </Stack>

          {created && (
            <div className="alert alert-success mb-0!" style={{ display: "grid", gap: 8 }}>
              <strong>Token "{created.name}" created. Copy it now: it won't be shown again.</strong>
              <code className="mono" style={{ wordBreak: "break-all" }}>{created.token}</code>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => void copyText(created.token, "Token")}><Copy size={13} />Copy token</Button>
                <Button type="button" variant="outline" size="sm" onClick={() => void copyText(command, "Command")}><Copy size={13} />Copy Claude Code command</Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setCreated(null)}>Done</Button>
              </div>
            </div>
          )}

          <form className={mcp.createForm} style={{ marginTop: 0 }} onSubmit={(e) => void create(e)}>
            <Field label="Name" htmlFor="mcp-token-name" className={mcp.createName}>
              <Input id="mcp-token-name" type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. laptop Claude Code" maxLength={80} required />
            </Field>
            <Field label="Access" className="w-40 flex-none">
              <AppSelect value={scope} onValueChange={setScope} options={SCOPE_OPTIONS} />
            </Field>
            {(scope === "write" || logs || actionLogs) && (
              <Field label="Projects" className="w-44 flex-none">
                <AppSelect
                  value={group}
                  onValueChange={setGroup}
                  options={[{ value: ALL_PROJECTS, label: "All projects" }, ...groups.map((name) => ({ value: name, label: `Group: ${name}` }))]}
                />
              </Field>
            )}
            <Field label="Expires" className="w-36 flex-none">
              <AppSelect value={expiry} onValueChange={setExpiry} options={EXPIRY_OPTIONS} />
            </Field>
            <div className="basis-full">
              <CheckRow
                control={<Switch checked={logs} onCheckedChange={setLogs} />}
                title="Allow reading container logs"
                hint="Running applications can print sensitive data in their logs."
              />
              <CheckRow
                control={<Switch checked={actionLogs} onCheckedChange={setActionLogs} />}
                title="Allow reading deployment action logs"
                hint="Build, deploy, pull, and certificate output can contain sensitive data."
              />
            </div>
            <fieldset className="min-w-0 basis-full rounded-md border border-border px-3 pb-3">
              <legend className="px-1 text-sm font-semibold">DNS permissions</legend>
              {scoped ? <Hint>DNS permissions require an all-projects token because zones are shared.</Hint> : <>
                <CheckRow control={<Switch checked={dnsRead} onCheckedChange={setDnsRead} />} title="Allow DNS reads"
                  hint="List records in DNS-enabled domains through the API or MCP." />
                <CheckRow control={<Switch checked={dnsWrite} onCheckedChange={setDnsWrite} />} title="Allow DNS writes"
                  hint="Possible danger. Use with extreme care. This token can request record changes." />
                <Hint>Review each request in <Link className="ext-link" to="/settings/domains?domainTab=dns">DNS approvals</Link>.</Hint>
              </>}
            </fieldset>
            <Button type="submit" disabled={creating || !name.trim()}>
              {creating ? <Loader size={13} className="spin" /> : <Plus size={13} />}
              Create token
            </Button>
          </form>

          {loading ? (
            <Hint>Loading…</Hint>
          ) : tokens.length === 0 ? (
            <Hint>No tokens yet.</Hint>
          ) : (
            <ul>{tokens.map((token) => <ApiTokenRow key={token.id} token={token} access={accessLabel(token)} onRevoke={(t) => void revoke(t)} />)}</ul>
          )}
        </Stack>
      </div>

      <ToolExplorer />
    </Stack>
  );
}
