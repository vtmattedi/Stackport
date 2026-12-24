import { useCallback, useEffect, useState } from "react";
import { Loader } from "lucide-react";
import { ApiError } from "../../../api/client";
import { Button } from "../../../components/ui/button";
import { Hint } from "../../../components/ui/text";
import { useConfirm } from "../../../components/ConfirmDialog";
import { encryptionApi, type MigrationInfo, type MigrationMode } from "./encryptionApi";
import { formatShortDateTime } from "../../../lib/format";
import { Group } from "../parts";
import parts from "../parts.module.scss";

/** Encryption tasks with a dry run and an execute: re-encrypting stored secrets, which finishes a key rotation. */
export default function EncryptionSection() {
  const confirmDialog = useConfirm();
  const [migrations, setMigrations] = useState<MigrationInfo[] | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [runError, setRunError] = useState<{ id: string; message: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setMigrations(await encryptionApi.list());
      setError("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Failed to load the encryption tasks");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const anyRunning = migrations?.some((m) => m.job.state === "running") ?? false;
  useEffect(() => {
    if (!anyRunning) return;
    const timer = window.setInterval(() => { void load(); }, 2000);
    return () => window.clearInterval(timer);
  }, [anyRunning, load]);

  async function start(migration: MigrationInfo, mode: MigrationMode) {
    if (pending || migration.job.state === "running" || (mode === "execute" && migration.executeUnavailableReason)) return;
    setPending(migration.id);
    setRunError(null);
    try {
      if (mode === "execute" && !(await confirmDialog({
        title: migration.title + "?",
        description: migration.executeWarning,
        body: migration.job.mode === "dry-run" && migration.job.report ? <Hint>{migration.job.report.summary}</Hint> : undefined,
        confirmLabel: "Encrypt again",
        destructive: migration.destructive,
      }))) return;
      const job = await encryptionApi.start(migration.id, mode);
      setMigrations((current) => current?.map((item) => item.id === migration.id ? { ...item, job } : item) ?? null);
      await load();
    } catch (err) {
      setRunError({ id: migration.id, message: err instanceof Error ? err.message : "Could not start the encryption task." });
    } finally {
      setPending(null);
    }
  }

  if (!migrations) return <Group id="encryption" views={["encryption"]} title="Encryption key"><div className={parts.list}><p className={parts.empty}>{error ? <>{error} <Button type="button" variant="outline" size="sm" onClick={() => void load()}>Try again</Button></> : "Loading…"}</p></div></Group>;
  return (
    <Group id="encryption" views={["encryption"]} title="Encryption key" description="Passwords, tokens and variables are stored encrypted. Run this after replacing the key, so nothing depends on the old one.">
      <ul className={parts.list}>{migrations.map((migration) => {
        const { job } = migration;
        const running = job.state === "running";
        return (
          <li key={migration.id} className={parts.row}>
            <span>{migration.title}</span>
            <span role="status">{running ? job.mode === "execute" ? "Encrypting again…" : "Checking…" : job.report ? <>{job.report.summary}{job.finishedAt && <small>{job.mode === "dry-run" ? "Checked" : "Done"} {formatShortDateTime(job.finishedAt)}</small>}</> : migration.description}</span>
            <span className={parts.tools}>
              <Button type="button" variant="outline" disabled={running || pending !== null} onClick={() => void start(migration, "dry-run")}>{running && job.mode === "dry-run" && <Loader size={14} className="spin" />}Check</Button>
              <Button type="button" variant="outline" disabled={running || pending !== null || !!migration.executeUnavailableReason} onClick={() => void start(migration, "execute")}>{running && job.mode === "execute" && <Loader size={14} className="spin" />}Encrypt again</Button>
            </span>
            {migration.executeUnavailableReason && <p className={parts.note}>{migration.executeUnavailableReason}</p>}
            {(runError?.id === migration.id || job.state === "failed") && <p role="alert" className={parts.note} data-bad="">{runError?.id === migration.id ? runError.message : job.error ?? "It failed without giving a reason."}</p>}
            {job.report && !running && job.report.items.length > 0 && <details className="col-span-full text-sm text-[var(--dim)]"><summary className="cursor-pointer">Details</summary>
              <ul className="mt-2 grid gap-1">{job.report.items.map((item, index) => <li key={index} style={{ color: item.status === "error" ? "var(--danger)" : item.status === "warn" ? "var(--warning)" : undefined }}>{item.label}{item.detail && `: ${item.detail}`}</li>)}</ul></details>}
          </li>
        );
      })}</ul>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </Group>
  );
}
