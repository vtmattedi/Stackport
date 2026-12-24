import type { ManagedDomain, ProjectDomain } from "../../api/types";
import { AppSelect } from "../../components/AppSelect";
import { CheckRow, Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { RadioGroup, RadioGroupItem } from "../../components/ui/radio-group";
import { Switch } from "../../components/ui/switch";

export type HostnameDraft = { value: string; baseId: number | null; canonical: "apex" | "www"; allowHttp: boolean };

export const newHostname = (bases: readonly ManagedDomain[]): HostnameDraft =>
  ({ value: "", baseId: (bases.find((base) => base.isDefault) ?? bases[0])?.id ?? null, canonical: "apex", allowHttp: false });

export const hostnameDraft = (host: ProjectDomain): HostnameDraft =>
  ({ value: host.label ?? "", baseId: host.managedDomainId, allowHttp: !host.useSsl, canonical: host.redirectApex ? "www" : "apex" });

/** What the server takes to make this hostname. */
export function hostnameRequest(draft: HostnameDraft): { domain: string } | { managedDomainId: number; label: string; canonical?: "apex" | "www" } {
  const value = draft.value.trim();
  return draft.baseId === null ? { domain: value } : { managedDomainId: draft.baseId, label: value, canonical: value === "@" ? draft.canonical : undefined };
}

/** A name under one of the saved domains, or a whole hostname. */
export function HostnameFields({ id, draft, setDraft, bases, disabled }: {
  id: string; draft: HostnameDraft; setDraft: (next: HostnameDraft) => void; bases: ManagedDomain[]; disabled: boolean;
}) {
  const base = bases.find((item) => item.id === draft.baseId);
  const label = draft.value.trim().toLowerCase();
  const apex = !!base && label === "@";
  const result = base && label ? (apex ? (draft.canonical === "www" ? "www." : "") + base.name : `${label}.${base.name}`) : null;
  return (
    <>
      {bases.length > 0 && (
        <Field label="Domain" htmlFor={`${id}-base`}>
          <AppSelect id={`${id}-base`} value={base ? String(base.id) : ""} disabled={disabled}
            onValueChange={(value) => setDraft({ ...draft, baseId: value ? Number(value) : null })}
            options={[...bases.map((item) => ({ value: String(item.id), label: item.name })), { value: "", label: "Another domain" }]} />
        </Field>
      )}
      <Field label={base ? "Name" : "Hostname"} htmlFor={`${id}-name`}
        hint={result ? <>It answers at <span className="mono wrap-anywhere text-foreground">{result}</span></> : base ? "Use @ for the domain itself." : "Its DNS record has to point at this server."}>
        <Input id={`${id}-name`} value={draft.value} disabled={disabled} required autoCapitalize="off" autoCorrect="off" spellCheck={false}
          placeholder={base ? "app" : "app.example.com"} onChange={(event) => setDraft({ ...draft, value: event.target.value })} />
      </Field>
      {apex && <RadioGroup value={draft.canonical} disabled={disabled} aria-label="Main address"
        onValueChange={(value) => setDraft({ ...draft, canonical: value === "www" ? "www" : "apex" })}>
        <CheckRow control={<RadioGroupItem value="apex" />} title={base.name} hint={`www.${base.name} redirects here.`} />
        <CheckRow control={<RadioGroupItem value="www" />} title={`www.${base.name}`} hint={`${base.name} redirects here.`} />
      </RadioGroup>}
      <CheckRow title="Use HTTPS" hint={draft.allowHttp ? "Visitors connect without encryption." : "The certificate is requested for you, and http:// redirects to https://."}
        control={<Switch checked={!draft.allowHttp} disabled={disabled} onCheckedChange={(on) => setDraft({ ...draft, allowHttp: !on })} />} />
    </>
  );
}
