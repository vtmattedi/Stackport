import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import { AppSelect } from "../../components/AppSelect";
import { NumberInput } from "../../components/NumberInput";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Stack } from "../../components/ui/stack";
import { Hint } from "../../components/ui/text";
import { Textarea } from "../../components/ui/textarea";
import { notify } from "../../lib/notify";
import type { DnsChange, DnsZone } from "../../api/domainManagement";
import { useApproveDnsChange } from "./DnsApprovals";

const types = ["A", "AAAA", "CNAME", "ALIAS", "MX", "TXT", "NS", "SOA", "SRV", "CAA"];

export function DnsRecordsPanel({ zone }: { zone: DnsZone }) {
  const approve = useApproveDnsChange();
  const [name, setName] = useState("");
  const [type, setType] = useState("A");
  const [ttl, setTtl] = useState<number | null>(3600);
  const nameInput = useRef<HTMLInputElement>(null);
  const [values, setValues] = useState("");
  const [busy, setBusy] = useState(false);
  const query = useQuery({ queryKey: ["dns-records", zone.id], queryFn: () => api.listDnsRecords(zone.id) });

  async function apply(change: DnsChange) {
    setBusy(true);
    try {
      const preview = await api.previewDnsChange(zone.id, change);
      await approve(zone.id, preview);
    } catch (error) { notify.error(error, "DNS change"); }
    finally { setBusy(false); }
  }

  return <section className="min-w-0 border-t border-border pt-3">
    <Stack gap={4}>
      <h3 className="text-sm font-semibold wrap-anywhere">DNS records for {zone.name}</h3>
      {query.error && <Alert variant="destructive"><AlertDescription>{query.error.message}</AlertDescription></Alert>}
      {query.isPending && <Hint>Loading records…</Hint>}
      {query.data?.records.length === 0 && <Hint>No records in this zone.</Hint>}
      {!!query.data?.records.length && <ul className="divide-y divide-border rounded-md border border-border">
        {query.data.records.map((record) => <li key={`${record.name}:${record.type}`} className="grid min-w-0 gap-2 p-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto]">
          <div className="flex flex-wrap items-start gap-2">
            <strong className="text-sm wrap-anywhere">{record.name}</strong>
            <Badge variant="outline">{record.type}</Badge>
            <Hint>{record.ttl}s TTL</Hint>
          </div>
          <div className="font-mono text-xs wrap-anywhere">{record.values.join(", ")}</div>
          {types.includes(record.type) && <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => {
              setName(record.name); setType(record.type); setTtl(record.ttl); setValues(record.values.join("\n")); nameInput.current?.focus();
            }}>Edit</Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void apply({ operation: "delete", name: record.name, type: record.type })}>Delete</Button>
          </div>}
        </li>)}
      </ul>}
      <form onSubmit={(event) => {
        event.preventDefault();
        if (ttl !== null) void apply({ operation: "replace", name, type, ttl, values: values.split("\n").map((value) => value.trim()).filter(Boolean) });
      }}>
        <Stack gap={3}>
          <h4 className="text-sm font-semibold">Add or replace a record set</h4>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Record name" htmlFor="dns-record-name"><Input ref={nameInput} id="dns-record-name" required value={name} onChange={(event) => setName(event.target.value)} placeholder="@ or www" /></Field>
            <Field label="Record type" htmlFor="dns-record-type"><AppSelect id="dns-record-type" value={type} onValueChange={setType} options={types.map((type) => ({ value: type, label: type }))} /></Field>
            <Field label="TTL (seconds)" htmlFor="dns-record-ttl"><NumberInput id="dns-record-ttl" min={1} max={2_147_483_647} value={ttl} onValueChange={setTtl} /></Field>
          </div>
          <Field label="Values" htmlFor="dns-record-values" hint="Enter one value per line. Saving replaces all values for this name and type.">
            <Textarea id="dns-record-values" required value={values} onChange={(event) => setValues(event.target.value)} />
          </Field>
          <div><Button disabled={busy || ttl === null || ttl < 1 || ttl > 2_147_483_647 || !name.trim() || !values.trim()} type="submit">Preview change</Button></div>
        </Stack>
      </form>
    </Stack>
  </section>;
}
