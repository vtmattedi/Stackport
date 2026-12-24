import { useState, type FormEvent } from "react";
import { Dialog } from "radix-ui";
import { Loader, X } from "lucide-react";
import { api } from "../../api/client";
import type { DomainSearchResult } from "../../api/domainManagement";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Field } from "../../components/ui/field";
import { Input } from "../../components/ui/input";
import { Stack } from "../../components/ui/stack";
import { Hint } from "../../components/ui/text";

export function DomainAvailability({ initialDomain }: { initialDomain: string }) {
  return <Dialog.Root>
    <Dialog.Trigger asChild><Button type="button" variant="outline">Check availability</Button></Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Overlay className="modal-backdrop">
        <Dialog.Content className="modal-panel">
          <div className="flex items-center justify-between gap-3">
            <Dialog.Title className="text-base font-semibold">Domain availability</Dialog.Title>
            <Dialog.Close asChild>
              <Button type="button" size="icon" variant="ghost" aria-label="Close domain availability"><X size={16} /></Button>
            </Dialog.Close>
          </div>
          <Dialog.Description className="mb-3 text-sm text-[var(--dim)]">See which domains Hostinger offers to register.</Dialog.Description>
          <AvailabilityForm initialDomain={initialDomain} />
        </Dialog.Content>
      </Dialog.Overlay>
    </Dialog.Portal>
  </Dialog.Root>;
}

function AvailabilityForm({ initialDomain }: { initialDomain: string }) {
  const [domain, setDomain] = useState(() => initialDomain.trim().split(".")[0] ?? "");
  const [tlds, setTlds] = useState("com, net, org, com.br, br");
  const [results, setResults] = useState<DomainSearchResult[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const extensions = tlds.split(",").map((value) => value.trim().replace(/^\./, "")).filter(Boolean);

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation();
    setResults(null);
    setError("");
    setBusy(true);
    try {
      const response = await api.searchHostingerDomains(domain.trim(), extensions);
      setResults(response.results);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not check domain availability.");
    } finally {
      setBusy(false);
    }
  }

  return <Stack gap={3}>
    <form className="grid gap-3" onSubmit={(event) => void search(event)}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Domain name" htmlFor="hostinger-search-name">
          <Input id="hostinger-search-name" required placeholder="example" value={domain} onChange={(event) => setDomain(event.target.value)} />
        </Field>
        <Field label="Extensions" htmlFor="hostinger-search-tlds">
          <Input id="hostinger-search-tlds" required value={tlds} onChange={(event) => setTlds(event.target.value)} />
        </Field>
      </div>
      <div><Button type="submit" disabled={busy || !domain.trim() || !extensions.length}>
        {busy && <Loader size={14} className="spin" />} Search Hostinger
      </Button></div>
    </form>
    {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
    {results && <Stack gap={2} aria-live="polite">
      {results.length ? results.map((result, index) => <div key={`${result.domain}-${index}`} className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2.5">
        <strong className="text-sm wrap-anywhere">{result.domain ?? "Unknown domain"}</strong>
        <Badge variant={result.is_available ? "secondary" : "outline"}>{result.is_available ? "Available" : "Unavailable"}</Badge>
        {result.is_premium && <Badge variant="outline">Premium</Badge>}
        {result.restriction && <Hint>{result.restriction}</Hint>}
      </div>) : <Hint>No results returned.</Hint>}
    </Stack>}
  </Stack>;
}
