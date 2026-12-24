import { useState } from "react";
import { Download, Loader } from "lucide-react";
import { api, ApiError } from "../../../api/client";
import type { RemoteBackupObject } from "../../../api/types";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import { Stack } from "../../../components/ui/stack";
import { Hint } from "../../../components/ui/text";

export function OffsiteArchives({ provider, location, revision, refreshConnection, busy = false, onSelect }: {
  provider: string; location: string; revision: string; refreshConnection: () => Promise<unknown>;
  busy?: boolean; onSelect?: (key: string, revision: string) => void;
}) {
  const [objects, setObjects] = useState<RemoteBackupObject[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [listing, setListing] = useState(false);
  const [error, setError] = useState("");

  async function list(next?: string) {
    setListing(true);
    setError("");
    if (!next) { setObjects(null); setCursor(null); }
    try {
      const page = await api.listExternalBackups(provider, revision, next);
      setObjects((previous) => next ? [...(previous ?? []), ...page.objects] : page.objects);
      setCursor(page.cursor);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setObjects(null);
        setCursor(null);
        await refreshConnection();
      }
      setError(error instanceof Error ? error.message : "Could not list external backups.");
    }
    finally { setListing(false); }
  }

  return <Stack gap={2}>
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm break-all">{location}</span>
      <Button type="button" variant="outline" size="sm" disabled={listing || busy} onClick={() => void list()}>
        {listing && <Loader size={14} className="spin" />}{objects ? "Refresh" : "Show backups"}
      </Button>
    </div>
    {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
    {objects?.length === 0 && <Hint>{cursor ? "No Stackport backups on this page." : "No Stackport backups here."}</Hint>}
    {objects?.map((object) => <div key={object.key} className="flex flex-wrap items-center gap-2 rounded border border-[var(--border)] p-2 text-sm">
      <span className="min-w-0 break-all">{object.key}</span>
      {object.modifiedAt && <Hint>{new Date(object.modifiedAt).toLocaleString()}</Hint>}
      {onSelect && <Button type="button" variant="outline" disabled={busy} onClick={() => onSelect(object.key, revision)}>Use this one</Button>}
      <Button asChild variant="ghost"><a href={api.externalBackupDownloadUrl(provider, object.key, revision)} download><Download size={14} />Download</a></Button>
    </div>)}
    {cursor && <div><Button type="button" variant="outline" size="sm" disabled={listing || busy} onClick={() => void list(cursor)}>Load more</Button></div>}
  </Stack>;
}
