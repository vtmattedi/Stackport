import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowUpRight, KeyRound, Loader, Mail, RotateCw, Save, ShieldCheck, Trash2 } from "lucide-react";
import { api, ApiError } from "../../api/client";
import type { CertbotEntry } from "../../api/types";
import { useConfirm } from "../../components/ConfirmDialog";
import { ListFilter } from "../../components/ListFilter";
import { Disclosure } from "../../components/Disclosure";
import { ServiceError } from "../../components/ServiceError";
import { StatusChip } from "../../components/StatusChip";
import { SubShellSectionHeader } from "../../components/SubShell";
import { Alert, AlertDescription, AlertTitle } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Stack } from "../../components/ui/stack";
import { Hint } from "../../components/ui/text";
import { useSystem } from "../../context/SystemContext";
import { formatShortDateTime } from "../../lib/format";
import { notify } from "../../lib/notify";
import { OutputBlock } from "./OutputBlock";

type Op = "issue" | "renew" | "delete";
type State = "expired" | "expiring" | "missing" | "unknown" | "valid";

const DAY_MS = 24 * 60 * 60 * 1000;

function stateOf(entry: CertbotEntry): State {
  if (!entry.hasCertificate) return "missing";
  if (entry.status === "expired") return "expired";
  if (entry.status === "expiring") return "expiring";
  if (entry.status === "unknown") return "unknown";
  return "valid";
}

/** Most urgent first: what is broken, then what is about to be, then what is fine. */
const URGENCY: Record<State, number> = { expired: 0, expiring: 1, missing: 2, unknown: 3, valid: 4 };

const BADGE_CLASS: Record<State, string> = {
  expired: "border-[var(--danger)] text-[var(--danger)]",
  expiring: "border-[var(--warning,#d29922)] text-[var(--warning,#d29922)]",
  missing: "text-[var(--dim)]",
  unknown: "text-[var(--dim)]",
  valid: "border-[var(--success)] text-[var(--success)]",
};

function expiryText(entry: CertbotEntry): string {
  if (!entry.hasCertificate) return "No certificate yet";
  if (!entry.expiresAt) return "End date unknown";
  const expiry = Date.parse(entry.expiresAt);
  if (!Number.isFinite(expiry)) return "End date unknown";
  const days = Math.floor((expiry - Date.now()) / DAY_MS);
  if (days < 0) return `Ended ${-days} ${-days === 1 ? "day" : "days"} ago`;
  if (days === 0) return "Ends today";
  return `Ends in ${days} ${days === 1 ? "day" : "days"}`;
}

/** Host > Certificates: which hostnames have a certificate and when it ends. Certificates are issued when a hostname is routed and renewed by
 *  a background check, so the buttons here are for when one needs a hand. */
export function CertbotSection() {
  const { system: data, instances, refreshSystem: refresh, certbotAction } = useSystem();
  const [params] = useSearchParams();
  const confirm = useConfirm();
  const certbot = data?.certbot;
  const [ops, setOps] = useState<Record<string, { op: Op | null; result: { ok: boolean; output: string } | null }>>({});
  const [emailDraft, setEmailDraft] = useState("");
  const [emailDirty, setEmailDirty] = useState(false);
  const [savingEmail, setSavingEmail] = useState(false);

  useEffect(() => {
    if (!emailDirty) setEmailDraft(certbot?.email ?? "");
  }, [certbot?.email, emailDirty]);

  const entries = useMemo(
    () => [...(certbot?.entries ?? [])].sort((a, b) => URGENCY[stateOf(a)] - URGENCY[stateOf(b)] || a.domain.localeCompare(b.domain)),
    [certbot?.entries],
  );
  const counts = entries.reduce<Record<State, number>>((acc, entry) => { acc[stateOf(entry)] += 1; return acc; }, { expired: 0, expiring: 0, missing: 0, unknown: 0, valid: 0 });

  // Project hostnames use their Domains tab and the console hostname uses Settings > Instance access.
  // Only hostnames nobody manages get those buttons here; the bulk buttons below work on all of them.
  const appDomain = data?.nginx?.layer?.app.enabled ? data.nginx.layer.app.domain : "";
  const ownerOf = (domain: string): { to: string; label: string } | null => {
    const project = (instances ?? []).find((candidate) => candidate.domains?.some((d) => d.domain === domain));
    if (project) return { to: `/instances/${project.id}/domains`, label: project.name };
    return appDomain && domain === appDomain ? { to: "/settings/access", label: "Stackport" } : null;
  };
  const hostname = params.get("q") ?? "";
  const [query, setQuery] = useState(hostname);
  useEffect(() => { setQuery(hostname); }, [hostname]);
  const [filter, setFilter] = useState<"all" | "attention" | "missing" | "valid">("all");
  const needsHand = entries.filter((entry) => stateOf(entry) === "expired" || stateOf(entry) === "expiring");
  const missing = entries.filter((entry) => stateOf(entry) === "missing");
  const needle = query.trim().toLowerCase();
  const shown = entries.filter((entry) => {
    const state = stateOf(entry);
    const inFilter = filter === "all" || (filter === "attention" && (state === "expired" || state === "expiring")) || (filter === "missing" && state === "missing") || (filter === "valid" && state === "valid");
    return inFilter && (!needle || entry.domain.toLowerCase().includes(needle));
  });
  const [bulk, setBulk] = useState<Op | null>(null);

  /** One certificate after another (Let's Encrypt rate-limits, and each run is a Docker container), then one summary. */
  async function runAll(op: "renew" | "issue", targets: CertbotEntry[]) {
    const ok = await confirm({
      title: op === "renew" ? `Renew ${targets.length} ${targets.length === 1 ? "certificate" : "certificates"}?` : `Issue ${targets.length} ${targets.length === 1 ? "certificate" : "certificates"}?`,
      description: `${targets.map((entry) => entry.domain).join(", ")}. They run one after the other.`,
      confirmLabel: op === "renew" ? "Renew" : "Issue",
    });
    if (!ok) return;
    setBulk(op);
    let worked = 0;
    const failed: string[] = [];
    for (const entry of targets) {
      setOps((prev) => ({ ...prev, [entry.domain]: { op, result: null } }));
      const final = await certbotAction(entry.domain, op);
      const result = final ? { ok: final.ok ?? false, output: final.log } : { ok: false, output: "Certbot action failed" };
      setOps((prev) => ({ ...prev, [entry.domain]: { op: null, result } }));
      if (result.ok) worked += 1; else failed.push(entry.domain);
    }
    setBulk(null);
    refresh();
    if (worked > 0) notify.success(`${worked} ${worked === 1 ? "certificate" : "certificates"} ${op === "renew" ? "renewed" : "issued"}.`);
    if (failed.length > 0) notify.error(new Error(failed.join(", ")), `${failed.length} could not be ${op === "renew" ? "renewed" : "issued"}`);
  }

  async function run(domain: string, op: Op) {
    if (op === "delete") {
      const ok = await confirm({
        title: `Delete the certificate for ${domain}?`,
        description: "The hostname stops serving HTTPS until a new certificate is issued.",
        confirmLabel: "Delete",
        destructive: true,
      });
      if (!ok) return;
    }
    setOps((prev) => ({ ...prev, [domain]: { op, result: null } }));
    const final = await certbotAction(domain, op);
    const result = final ? { ok: final.ok ?? false, output: final.log } : { ok: false, output: "Certbot action failed" };
    setOps((prev) => ({ ...prev, [domain]: { op: null, result } }));
    refresh();
  }

  async function saveEmail() {
    setSavingEmail(true);
    try {
      const result = await api.updateCertbotEmail(emailDraft);
      setEmailDraft(result.email);
      setEmailDirty(false);
      notify.success(result.emailConfigured ? "Certificate email saved." : "Certificate email cleared.");
      refresh();
    } catch (err) {
      notify.error(err instanceof ApiError ? new Error(err.message) : err, "Could not save the certificate email");
    } finally {
      setSavingEmail(false);
    }
  }

  const emailField = (
    <form className="grid max-w-md gap-3" onSubmit={(event) => { event.preventDefault(); void saveEmail(); }}>
      <Field label="ACME account email" htmlFor="certbot-email" hint="Certbot uses this address to register the certificate account.">
        <Input id="certbot-email" type="email" value={emailDraft} placeholder="admin@example.com" onChange={(event) => { setEmailDraft(event.target.value); setEmailDirty(true); }} />
      </Field>
      <div className="form-actions"><Button type="submit" variant="outline" disabled={savingEmail || emailDraft.trim() === (certbot?.email ?? "")}>
        {savingEmail ? <Loader size={13} className="spin" /> : <Save size={13} />} Save account email
      </Button></div>
    </form>
  );

  return (
    <>
      <SubShellSectionHeader
        title="Certificates"
        icon={ShieldCheck}
        meta={certbot && <StatusChip ok={certbot.available} labels={["available", "unavailable"]} />}
        description="Review TLS for routed hostnames and manage certificates that need attention."
      />
      {!certbot ? (
        <Loader size={14} className="spin" />
      ) : !certbot.available ? (
        <ServiceError service="Certificate management" reason={certbot.reason} />
      ) : (
        <Stack gap={4}>
          {!certbot.emailConfigured && (
            <Alert>
              <Mail size={14} />
              <AlertTitle>Set a certificate email to issue certificates</AlertTitle>
              <AlertDescription><a className="ext-link" href="#certificate-account">Configure the certificate account</a></AlertDescription>
            </Alert>
          )}

          {entries.length === 0 ? (
            <div className="card mb-0!"><Hint>Add a hostname under HTTP hostnames in a project, or set the console hostname under <Link to="/settings/access">Instance access</Link>.</Hint></div>
          ) : (
            <div className="card mb-0!">
              <Stack gap={3}>
                <ListFilter
                  label="hostnames"
                  query={query}
                  onQueryChange={setQuery}
                  placeholder="Search hostnames"
                  value={filter}
                  onValueChange={setFilter}
                  options={[
                    { value: "all", label: "All", count: entries.length },
                    { value: "attention", label: "Needs attention", count: needsHand.length },
                    { value: "missing", label: "No certificate", count: missing.length },
                    { value: "valid", label: "Valid", count: counts.valid },
                  ]}
                />
                {(needsHand.length > 0 || (missing.length > 0 && certbot.emailConfigured)) && (
                  <Disclosure title="Batch certificate actions">
                  <div className="form-actions">
                    {needsHand.length > 0 && (
                      <Button type="button" size="sm" disabled={bulk !== null} onClick={() => void runAll("renew", needsHand)}>
                        {bulk === "renew" ? <Loader size={13} className="spin" /> : <RotateCw size={13} />} Review {needsHand.length} renewals
                      </Button>
                    )}
                    {missing.length > 0 && certbot.emailConfigured && (
                      <Button type="button" size="sm" variant="outline" disabled={bulk !== null} onClick={() => void runAll("issue", missing)}>
                        {bulk === "issue" ? <Loader size={13} className="spin" /> : <KeyRound size={13} />} Review {missing.length} issuances
                      </Button>
                    )}
                  </div>
                  </Disclosure>
                )}
                {shown.length === 0 && <Hint>No hostname matches.</Hint>}
                <ul>
                  {shown.map((entry) => {
                    const state = stateOf(entry);
                    const current = ops[entry.domain] ?? { op: null, result: null };
                    const busy = current.op !== null;
                    const urgent = state === "expired" || state === "expiring";
                    const owner = ownerOf(entry.domain);
                    return (
                      <li key={entry.domain} className="border-b border-border py-3 last:border-b-0">
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                          <div className="grid min-w-0 flex-1 basis-64 gap-1">
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                              <span className="mono break-all" title={entry.path ?? undefined}>{entry.domain}</span>
                              <Badge variant="outline" className={BADGE_CLASS[state]}>{state}</Badge>
                            </div>
                            <div className="text-xs text-[var(--dim)]" title={entry.expiresAt ? formatShortDateTime(entry.expiresAt) : undefined}>
                              {expiryText(entry)}{entry.issuer ? ` · ${entry.issuer}` : ""}
                            </div>
                          </div>
                          {owner ? (
                            <div className="form-actions"><Button size="sm" variant="outline" asChild>
                              <Link to={owner.to} aria-label={`Manage ${entry.domain} on ${owner.label}`}>Manage hostname<ArrowUpRight size={12} /></Link>
                            </Button></div>
                          ) : (
                          <div className="form-actions">
                            {state === "missing" ? (
                              <Button type="button" size="sm" disabled={busy || bulk !== null || !certbot.emailConfigured} aria-label={`Issue certificate for ${entry.domain}`} title={certbot.emailConfigured ? undefined : "Set a certificate email first"} onClick={() => void run(entry.domain, "issue")}>
                                {current.op === "issue" ? <Loader size={12} className="spin" /> : <KeyRound size={12} />} Issue certificate
                              </Button>
                            ) : (
                              <>
                                <Button type="button" size="sm" variant={urgent ? "default" : "outline"} disabled={busy || bulk !== null} aria-label={`Renew certificate for ${entry.domain}`} onClick={() => void run(entry.domain, "renew")}>
                                  {current.op === "renew" ? <Loader size={12} className="spin" /> : <RotateCw size={12} />} Renew certificate
                                </Button>
                                <Button type="button" size="sm" variant="outline" disabled={busy || bulk !== null} aria-label={`Delete the certificate for ${entry.domain}`} onClick={() => void run(entry.domain, "delete")}>
                                  {current.op === "delete" ? <Loader size={12} className="spin" /> : <Trash2 size={12} />} Delete certificate
                                </Button>
                              </>
                            )}
                          </div>
                          )}
                        </div>
                        {current.result && (
                          <div className="mt-2">
                            <OutputBlock output={current.result.output} ok={current.result.ok} onDismiss={() => setOps((prev) => ({ ...prev, [entry.domain]: { op: null, result: null } }))} />
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </Stack>
            </div>
          )}

          <section id="certificate-account" aria-label="Certificate account maintenance">
            {certbot.emailConfigured ? <Disclosure title="Certificate account" meta={certbot.email || undefined}>{emailField}</Disclosure> : (
              <div className="card"><h3 className="card-title"><Mail size={13} />Certificate account</h3>{emailField}</div>
            )}
          </section>
        </Stack>
      )}
    </>
  );
}
