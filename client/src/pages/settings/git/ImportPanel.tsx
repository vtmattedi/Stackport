import { useState } from "react";
import { Loader } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "../../../api/client";
import type { GithubImportOutcome, GithubScanEntry } from "../../../api/types";
import { Button } from "../../../components/ui/button";
import { Checkbox } from "../../../components/ui/checkbox";
import { Panel } from "../../../components/ui/panel";
import { notify } from "../../../lib/notify";
import parts from "../parts.module.scss";

const MAX_IMPORT = 50;
export interface ImportScan { installationId: number; account: string; entries: GithubScanEntry[]; truncated: boolean; warning: string }

/** Turns repositories into projects, several at a time. The panel then shows what became of each. */
export function ImportPanel({ scan, onClose, onImported }: { scan: ImportScan; onClose: () => void; onImported: () => void }) {
  const importable = (entry: GithubScanEntry) => entry.composeFiles.length > 0 && !entry.importedAs;
  const [chosen, setChosen] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [outcomes, setOutcomes] = useState<GithubImportOutcome[] | null>(null);
  const entries = [...scan.entries].sort((a, b) => Number(importable(b)) - Number(importable(a)));

  async function run() {
    setBusy(true);
    try { setOutcomes((await api.importGithubRepositories(scan.installationId, chosen)).outcomes); onImported(); }
    catch (error) { notify.error(error, "The repositories were not imported"); }
    finally { setBusy(false); }
  }
  return (
    <Panel open size="wide" onOpenChange={(open) => { if (!open && !busy) onClose(); }} title={outcomes ? "Imported" : `Import from ${scan.account}`}
      description={outcomes ? undefined : "Each one becomes a project on its default branch. Nothing is deployed yet."}
      footer={<div className={parts.footer}>{outcomes ? <Button type="button" onClick={onClose}>Done</Button> : <Button type="button" disabled={busy || chosen.length === 0} onClick={() => void run()}>{busy && <Loader size={14} className="spin" />}{chosen.length === 0 ? "Import" : `Import ${chosen.length}`}</Button>}</div>}>
      {outcomes ? (
        <ul className={parts.list}>{outcomes.map((outcome) => <li key={outcome.repositoryId} className={parts.row}><span>{outcome.fullName ?? outcome.repositoryId}</span>
          <span>{outcome.status === "created" && outcome.project ? <>Now the project <Link className="ext-link" to={`/instances/${outcome.project.id}`}>{outcome.project.name}</Link></> : `Skipped. ${outcome.reason ?? ""}`}</span></li>)}</ul>
      ) : <div className="grid gap-3">
        {scan.warning && <p className="text-sm text-[var(--warning)]">{scan.warning}</p>}
        {(scan.truncated || scan.entries.length > MAX_IMPORT) && <p className="text-sm text-[var(--dim)]">{scan.truncated && "Only the first 100 repositories are listed. "}{scan.entries.length > MAX_IMPORT && `Up to ${MAX_IMPORT} at a time.`}</p>}
        <ul className={parts.list}>
          {entries.length === 0 && <li className={parts.empty}>GitHub shows no repositories here.</li>}
          {entries.map((entry) => {
            const checked = chosen.includes(entry.repositoryId);
            const usable = importable(entry);
            return (
              <li key={entry.repositoryId}><label className="flex min-h-14 items-center gap-3 px-4 py-2" data-off={!usable || undefined}>
                <Checkbox checked={checked} disabled={!usable || busy || (!checked && chosen.length >= MAX_IMPORT)} aria-label={`Import ${entry.fullName}`}
                  onCheckedChange={(on) => setChosen(on === true ? [...chosen, entry.repositoryId] : chosen.filter((id) => id !== entry.repositoryId))} />
                <span className="grid min-w-0 text-[15px] wrap-anywhere" style={usable ? undefined : { color: "var(--dim)" }}>{entry.fullName}
                  <small className="text-[13px] text-[var(--dim)]">{entry.importedAs ? `Already the project ${entry.importedAs.name}` : usable ? entry.composeFiles.join(", ") : entry.note}{entry.isPrivate && " · private"}{entry.archived && " · archived"}</small></span>
              </label></li>
            );
          })}
        </ul>
      </div>}
    </Panel>
  );
}
