import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Ellipsis, Pencil, Plus, Trash2 } from "lucide-react";
import { api } from "../../api/client";
import { AppSelect } from "../../components/AppSelect";
import { NumberInput } from "../../components/NumberInput";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Menu, MenuItem } from "../../components/ui/menu";
import { Hint } from "../../components/ui/text";
import { Textarea } from "../../components/ui/textarea";
import { notify } from "../../lib/notify";
import type { DnsChange, DnsRecord, DnsZone } from "../../api/domainManagement";
import { useApproveDnsChange } from "./DnsApprovals";

const types = ["A", "AAAA", "CNAME", "ALIAS", "MX", "TXT", "NS", "SOA", "SRV", "CAA"];

export function DnsRecordsPanel({ zone }: { zone: DnsZone }) {
  const approve = useApproveDnsChange();
  const [name, setName] = useState("");
  const [type, setType] = useState("A");
  const [ttl, setTtl] = useState<number | null>(3600);
  const [values, setValues] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const query = useQuery({ queryKey: ["dns-records", zone.id], queryFn: () => api.listDnsRecords(zone.id) });

  async function apply(change: DnsChange) {
    setBusy(true);
    try {
      const preview = await api.previewDnsChange(zone.id, change);
      if (await approve(zone.id, preview)) setEditing(false);
    } catch (error) { notify.error(error, "DNS change"); }
    finally { setBusy(false); }
  }

  function start(record?: DnsRecord) {
    setName(record?.name ?? "");
    setType(record?.type ?? "A");
    setTtl(record?.ttl ?? 3600);
    setValues(record?.values.join("\n") ?? "");
    setEditing(true);
  }

  return (
    <div className="grid gap-5">
      {editing ? <form className="grid gap-4 rounded-lg border border-border p-4" onSubmit={(event) => {
        event.preventDefault();
        if (ttl !== null) void apply({ operation: "replace", name, type, ttl, values: values.split("\n").map((value) => value.trim()).filter(Boolean) });
      }}>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Name" htmlFor="dns-record-name"><Input id="dns-record-name" autoFocus required value={name} onChange={(event) => setName(event.target.value)} placeholder="@ or www" autoCapitalize="none" spellCheck={false} /></Field>
          <Field label="Type" htmlFor="dns-record-type"><AppSelect id="dns-record-type" value={type} onValueChange={setType} options={types.map((type) => ({ value: type, label: type }))} /></Field>
          <Field label="TTL in seconds" htmlFor="dns-record-ttl"><NumberInput id="dns-record-ttl" min={1} max={2_147_483_647} value={ttl} onValueChange={setTtl} /></Field>
        </div>
        <Field label="Values" htmlFor="dns-record-values" hint="One on each line. They replace every value this name and type has now.">
          <Textarea id="dns-record-values" className="font-mono" required value={values} onChange={(event) => setValues(event.target.value)} />
        </Field>
        <div className="form-actions">
          <Button type="submit" disabled={busy || ttl === null || ttl < 1 || !name.trim() || !values.trim()}>Review the change</Button>
          <Button type="button" variant="ghost" disabled={busy} onClick={() => setEditing(false)}>Cancel</Button>
        </div>
      </form> : <div><Button type="button" variant="outline" onClick={() => start()}><Plus size={14} />Add a record</Button></div>}
      {query.error && <Alert variant="destructive"><AlertDescription>{query.error.message}</AlertDescription></Alert>}
      {query.isPending && <Hint>Loading records…</Hint>}
      {query.data?.records.length === 0 && <Hint>No records yet.</Hint>}
      {!!query.data?.records.length && <ul className="divide-y divide-border rounded-lg border border-border">
        {query.data.records.map((record) => <li key={`${record.name}:${record.type}`} className="flex min-w-0 items-center gap-3 py-2 pr-1.5 pl-4">
          <div className="grid min-w-0 flex-1 gap-0.5">
            <span className="text-sm wrap-anywhere"><strong className="mono">{record.name}</strong> <span className="text-[var(--dim)]">{record.type}, {record.ttl} s</span></span>
            <span className="mono text-[13px] wrap-anywhere text-[var(--dim)]">{record.values.join(", ")}</span>
          </div>
          {types.includes(record.type) && <Menu label={`Actions for ${record.name} ${record.type}`} trigger={<Button type="button" variant="ghost" size="icon" disabled={busy} aria-label={`Actions for ${record.name} ${record.type}`}><Ellipsis size={16} /></Button>}>
            <MenuItem onSelect={() => start(record)}><Pencil />Edit</MenuItem>
            <MenuItem danger onSelect={() => void apply({ operation: "delete", name: record.name, type: record.type })}><Trash2 />Delete</MenuItem>
          </Menu>}
        </li>)}
      </ul>}
    </div>
  );
}
