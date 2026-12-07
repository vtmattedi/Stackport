import { useState, type FormEvent } from "react";
import { api } from "../../api/client";
import type { DomainSearchResult } from "../../api/domainManagement";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Stack } from "../../components/ui/stack";
import { Hint } from "../../components/ui/text";
import { notify } from "../../lib/notify";

export function DomainAvailability() {
  const [domain, setDomain] = useState("");
  const [tlds, setTlds] = useState("com, net, org, com.br, br");
  const [results, setResults] = useState<DomainSearchResult[] | null>(null);
  const [busy, setBusy] = useState(false);
  const extensions = tlds.split(",").map((value) => value.trim()).filter(Boolean);

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setResults(null);
    setBusy(true);
    try {
      const response = await api.searchHostingerDomains(domain.trim(), extensions);
      setResults(response.results);
    } catch (error) {
      notify.error(error, "Domain availability");
    } finally {
      setBusy(false);
    }
  }

  return <section className="card mb-0!">
    <div className="card-title">Domain availability</div>
    <form onSubmit={(event) => void search(event)}>
      <Stack gap={3}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Domain name" htmlFor="hostinger-search-name">
            <Input id="hostinger-search-name" required placeholder="example" value={domain} onChange={(event) => setDomain(event.target.value)} />
          </Field>
          <Field label="Extensions" htmlFor="hostinger-search-tlds">
            <Input id="hostinger-search-tlds" required value={tlds} onChange={(event) => setTlds(event.target.value)} />
          </Field>
        </div>
        <div><Button type="submit" variant="outline" disabled={busy || !domain.trim() || !extensions.length}>Check availability</Button></div>
      </Stack>
    </form>
    {results && <Stack gap={2} className="mt-3" aria-live="polite">
      {results.length ? results.map((result, index) => <div key={`${result.domain}-${index}`} className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2.5">
        <strong className="text-sm wrap-anywhere">{result.domain ?? "Unknown domain"}</strong>
        <Badge variant={result.is_available ? "secondary" : "outline"}>{result.is_available ? "Available" : "Unavailable"}</Badge>
        {result.is_premium && <Badge variant="outline">Premium</Badge>}
        {result.restriction && <Hint>{result.restriction}</Hint>}
      </div>) : <Hint>No results returned.</Hint>}
    </Stack>}
  </section>;
}
