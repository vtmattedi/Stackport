import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { api } from "../../../api/client";
import type { ApiToken, OAuthConnection } from "../../../api/types";
import { useConfirm } from "../../../components/ConfirmDialog";
import { Button } from "../../../components/ui/button";
import { formatShortDate, formatTimeAgo } from "../../../lib/format";
import { notify } from "../../../lib/notify";
import { Group } from "../parts";
import parts from "../parts.module.scss";

export const TOKENS_KEY = ["api-tokens"];
const APPS_KEY = ["oauth-connections"];

/** What a token or a connected app may do, in words. */
function access({ scopes, projectGroup }: Pick<ApiToken, "scopes" | "projectGroup">): string {
  if (scopes.includes("status")) return projectGroup ? `Live status of ${projectGroup}` : "Live status of everything";
  const allowed = [scopes.includes("write") ? "Read and change" : "Read only"];
  if (scopes.includes("logs")) allowed.push("container logs");
  if (scopes.includes("action_logs")) allowed.push("deploy logs");
  if (scopes.includes("dns_write")) allowed.push("ask for DNS changes");
  else if (scopes.includes("dns_read")) allowed.push("read DNS");
  return allowed.join(", ") + (projectGroup ? `; changes and logs only in ${projectGroup}` : "");
}
const ended = (token: ApiToken) => token.revokedAt ? "Revoked" : token.expiresAt && Date.parse(token.expiresAt) <= Date.now() ? "Expired" : null;

/** Everything that can reach this server without your password: tokens and apps you approved. */
export function Tokens({ onNew }: { onNew: () => void }) {
  const confirm = useConfirm();
  const cache = useQueryClient();
  const tokens = useQuery({ queryKey: TOKENS_KEY, queryFn: api.listApiTokens });
  const apps = useQuery({ queryKey: APPS_KEY, queryFn: api.listOAuthConnections });
  const [showEnded, setShowEnded] = useState(false);
  const all = tokens.data ?? [];
  const live = all.filter((token) => !ended(token));
  const old = all.filter(ended);
  const error = tokens.error ?? apps.error;

  async function end(name: string, key: readonly string[], work: () => Promise<unknown>) {
    if (!(await confirm({ title: `End access for ${name}?`, description: "It stops working within a minute. This cannot be undone.", confirmLabel: "End access", destructive: true }))) return;
    try { await work(); notify.success(`${name} no longer has access.`); }
    catch (failure) { notify.error(failure, "Access was not ended"); }
    finally { void cache.invalidateQueries({ queryKey: key }); }
  }
  const tokenRow = (token: ApiToken) => (
    <li key={token.id} className={parts.row}>
      <span>{token.name}{ended(token) && <span className={parts.tag}>{ended(token)}</span>}<small>Token {token.prefix}…</small></span>
      <span>{access(token)}<small>{token.lastUsedAt ? `Used ${formatTimeAgo(token.lastUsedAt)}` : "Never used"}{!ended(token) && (token.expiresAt ? ` · until ${formatShortDate(token.expiresAt)}` : " · never expires")}</small></span>
      <span className={parts.tools}>{!ended(token) && <Button type="button" variant="outline" size="sm" aria-label={`Revoke ${token.name}`} onClick={() => void end(token.name, TOKENS_KEY, () => api.revokeApiToken(token.id))}>Revoke</Button>}</span>
    </li>
  );
  const appRow = (app: OAuthConnection) => (
    <li key={`app-${app.id}`} className={parts.row}>
      <span>{app.clientName}<small>Signed in with the browser</small></span>
      <span>{access(app)}<small>Connected {formatTimeAgo(app.connectedAt)}</small></span>
      <span className={parts.tools}><Button type="button" variant="outline" size="sm" aria-label={`Disconnect ${app.clientName}`} onClick={() => void end(app.clientName, APPS_KEY, () => api.disconnectOAuthApp(app.id))}>Disconnect</Button></span>
    </li>
  );
  return (
    <Group id="access" views={["access"]} title="Who has access" description="Apps you approved and tokens you made. An app that is not used for 30 days has to be approved again." actions={<Button type="button" variant="outline" onClick={onNew}><Plus size={15} />New token</Button>}>
      <ul className={parts.list}>
        {error ? <li className={parts.empty} role="alert">{error.message} <Button type="button" variant="outline" size="sm" onClick={() => { void tokens.refetch(); void apps.refetch(); }}>Try again</Button></li>
          : !tokens.data || !apps.data ? <li className={parts.empty}>Loading…</li> : apps.data.length + live.length === 0 && <li className={parts.empty}>Nothing has access yet.</li>}
        {apps.data?.map(appRow)}
        {live.map(tokenRow)}
        {showEnded && old.map(tokenRow)}
      </ul>
      {old.length > 0 && <div><Button type="button" variant="ghost" size="sm" onClick={() => setShowEnded(!showEnded)}>{showEnded ? "Hide old tokens" : `Show ${old.length} old ${old.length === 1 ? "token" : "tokens"}`}</Button></div>}
    </Group>
  );
}
