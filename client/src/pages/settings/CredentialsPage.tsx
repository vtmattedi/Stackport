import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MoreHorizontal, Plus, Star, Trash2 } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../../api/client";
import type { CredentialUse, VaultCredential } from "../../api/types";
import { useConfirm } from "../../components/ConfirmDialog";
import { Button } from "../../components/ui/button";
import { Menu, MenuItem } from "../../components/ui/menu";
import { formatShortDate } from "../../lib/format";
import { notify } from "../../lib/notify";
import { sourceControlPath } from "../../lib/sourceControl";
import { CredentialPanel, isCredentialKind, type CredentialKind } from "./credentials/CredentialPanel";
import { Hostinger } from "./credentials/Hostinger";
import { Group } from "./parts";
import parts from "./parts.module.scss";

const INVENTORY_KEY = ["credentials", "inventory"];
const TYPES: Record<string, string> = { github: "GitHub token", api_key: "Email API key", hostinger: "Hostinger token", backblaze_b2: "Backblaze B2 key", webhook: "Webhook secret" };

function usePath(usage: CredentialUse): string | undefined {
  switch (usage.kind) {
    case "project": return usage.projectId === null ? undefined : `/projects/${usage.projectId}/settings`;
    case "email": return "/settings/notifications#email";
    case "poller": return sourceControlPath("triggers");
    case "hostinger": return "/settings/credentials#hostinger";
    case "backup": return "/server/backups?backupTab=destinations";
    case "webhook": return undefined;
  }
}
/** The two integrations that would break without a word, so the server refuses the delete. */
function removalBlocker(credential: VaultCredential): CredentialUse | undefined {
  const kind = credential.type === "hostinger" ? "hostinger" : credential.type === "backblaze_b2" ? "backup" : null;
  return credential.uses.find((usage) => usage.kind === kind);
}

/** Settings > Credentials: every saved secret and what uses it, then the Hostinger account. */
export default function CredentialsPage() {
  const confirm = useConfirm();
  const cache = useQueryClient();
  const [params, setParams] = useSearchParams();
  const query = useQuery({ queryKey: INVENTORY_KEY, queryFn: api.listVaultCredentials });
  const [busy, setBusy] = useState(false);
  const adding = params.get("add");
  const credentials = query.data ?? [];

  function setAdding(kind: CredentialKind | null) {
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (kind) next.set("add", kind); else next.delete("add");
      return next;
    }, { replace: true });
  }
  async function change(failed: string, work: () => Promise<unknown>, done: string) {
    setBusy(true);
    try { await work(); notify.success(done); }
    catch (error) { notify.error(error, failed); }
    finally { await cache.invalidateQueries({ queryKey: ["credentials"] }); setBusy(false); }
  }
  async function remove(credential: VaultCredential) {
    const { uses, alias, id } = credential;
    if (!(await confirm({
      title: `Delete ${alias}?`, description: uses.length ? "These lose access:" : "Nothing uses it.",
      body: uses.length > 0 ? <ul className="max-h-44 list-disc overflow-y-auto pl-5 text-sm wrap-anywhere">{uses.map((usage, index) => <li key={index}>{usage.name}</li>)}</ul> : undefined,
      confirmLabel: "Delete", destructive: true,
    }))) return;
    await change("It was not deleted", () => api.deleteCredential(id), `${alias} deleted.`);
  }

  return (
    <div className={parts.page}>
      <Group id="saved" title="Saved credentials" description="Stored encrypted. Nobody can read them back here." actions={<Button type="button" onClick={() => setAdding("github")}><Plus size={15} />Add</Button>}>
        <ul className={parts.list}>
          {!query.data ? <li className={parts.empty}>{query.error ? <>{query.error.message} <Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>Try again</Button></> : "Loading…"}</li> : credentials.length === 0 && <li className={parts.empty}>Nothing saved yet. Add a token to read a private repository.</li>}
          {credentials.map((credential) => {
            const blocker = removalBlocker(credential);
            const github = credential.type === "github";
            const detail = [TYPES[credential.type] ?? credential.type, github && credential.username, credential.type === "webhook" && credential.headerName, credential.description].filter(Boolean).join(" · ");
            return (
              <li key={credential.id} className={parts.row}>
                <span>{credential.alias}{github && credential.isDefault && <span className={parts.tag}>Default</span>}<small>{detail}</small></span>
                <span>{credential.uses.length === 0 ? "Not used" : <>Used by {credential.uses.map((usage, index) => {
                  const href = usePath(usage);
                  return <span key={index}>{index > 0 && ", "}{href ? <Link className="ext-link" to={href}>{usage.name}</Link> : usage.name}</span>;
                })}</>}<small>Added {formatShortDate(credential.createdAt)}</small></span>
                <span className={parts.tools}><Menu label={`Actions for ${credential.alias}`} trigger={<Button type="button" variant="ghost" size="icon" disabled={busy} aria-label={`Actions for ${credential.alias}`}><MoreHorizontal size={17} /></Button>}>
                  {github && <MenuItem onSelect={() => void change("The default did not change", () => credential.isDefault ? api.clearDefaultCredential() : api.setDefaultCredential(credential.id), credential.isDefault ? "There is no default token now." : `${credential.alias} is the default token.`)}><Star size={15} />{credential.isDefault ? "Stop using as default" : "Use by default"}</MenuItem>}
                  <MenuItem danger disabled={!!blocker} onSelect={() => void remove(credential)}><Trash2 size={15} />{blocker ? `In use by ${blocker.name}` : "Delete"}</MenuItem>
                </Menu></span>
              </li>
            );
          })}
        </ul>
        <p className="text-sm text-[var(--dim)]">Backblaze keys are added where the <Link className="ext-link" to="/server/backups?backupTab=destinations">backup copies</Link> are set up.</p>
      </Group>
      <Hostinger />
      {isCredentialKind(adding) && <CredentialPanel kind={adding} onKindChange={setAdding} onClose={() => setAdding(null)} onSaved={() => { setAdding(null); void cache.invalidateQueries({ queryKey: ["credentials"] }); notify.success("Saved."); }} />}
    </div>
  );
}
