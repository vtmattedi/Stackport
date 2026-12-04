import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client";
import { AppSelect } from "../../components/AppSelect";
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
  const [ttl, setTtl] = useState("3600");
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

  return <section className="card mb-0!">
    <div className="card-title">DNS records for {zone.name}</div>
    <Stack gap={4}>
      {query.error && <Hint>{query.error.message}</Hint>}
      {query.isPending && <Hint>Loading records…</Hint>}
      {query.data && <div className="table-wrap"><table>
        <thead><tr><th>Name</th><th>Type</th><th>TTL</th><th>Values</th><th>Actions</th></tr></thead>
        <tbody>{query.data.records.map((record) => <tr key={`${record.name}:${record.type}`}>
          <td>{record.name}</td><td>{record.type}</td><td>{record.ttl}s</td><td className="break-all">{record.values.join(", ")}</td>
          <td>{types.includes(record.type) && <div className="flex gap-2">
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { setName(record.name); setType(record.type); setTtl(String(record.ttl)); setValues(record.values.join("\n")); }}>Edit</Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void apply({ operation: "delete", name: record.name, type: record.type })}>Delete</Button>
          </div>}</td>
        </tr>)}</tbody>
      </table></div>}
      <form onSubmit={(event) => { event.preventDefault(); void apply({ operation: "replace", name, type, ttl: Number(ttl), values: values.split("\n").map((value) => value.trim()).filter(Boolean) }); }}>
        <Stack gap={3}>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Record name" htmlFor="dns-record-name"><Input id="dns-record-name" required value={name} onChange={(event) => setName(event.target.value)} placeholder="@ or www" /></Field>
            <Field label="Record type"><AppSelect value={type} onValueChange={setType} options={types.map((type) => ({ value: type, label: type }))} /></Field>
            <Field label="TTL (seconds)" htmlFor="dns-record-ttl"><Input id="dns-record-ttl" required type="number" min={1} value={ttl} onChange={(event) => setTtl(event.target.value)} /></Field>
          </div>
          <Field label="Values" htmlFor="dns-record-values" hint="Enter one value per line. Saving replaces all values for this name and type.">
            <Textarea id="dns-record-values" required value={values} onChange={(event) => setValues(event.target.value)} />
          </Field>
          <div><Button disabled={busy || !name.trim() || !values.trim()} type="submit">Preview change</Button></div>
        </Stack>
      </form>
    </Stack>
  </section>;
}
