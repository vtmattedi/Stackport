import { useCallback, useEffect, useState } from "react";
import { AlertCircle, AlertTriangle, CheckCircle2, Info, Loader, Play, Search } from "lucide-react";
import { ApiError } from "../../../api/client";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import { Hint } from "../../../components/ui/text";
import { useConfirm } from "../../../components/ConfirmDialog";
import { encryptionApi, type MigrationInfo, type MigrationMode, type ReportStatus } from "./encryptionApi";
import styles from "./EncryptionSection.module.scss";

const STATUS_ICON: Record<ReportStatus, typeof Info> = { ok: CheckCircle2, warn: AlertTriangle, error: AlertCircle, info: Info };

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
        confirmLabel: "Execute rotation",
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

  if (error && !migrations) return <Alert variant="destructive"><AlertCircle size={14} /><AlertDescription>
    {error}<div className="form-actions mt-2"><Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button></div>
  </AlertDescription></Alert>;
  if (!migrations) return <div className={styles.empty}><Loader size={14} className="spin" /> Loading…</div>;
  if (!migrations.length) return <div className={styles.empty}>Nothing to run.</div>;

  return (
    <div className={styles.list}>
      {error && <Alert variant="destructive"><AlertCircle size={14} /><AlertDescription>{error}</AlertDescription></Alert>}
      {migrations.map((migration) => {
        const { job } = migration;
        const running = job.state === "running";
        return (
          <section key={migration.id} className={styles.card}>
            <h3 className="text-sm font-semibold">{migration.title}</h3>
            <p className={styles.description}>{migration.description}</p>
            {migration.executeUnavailableReason && <Alert>
              <AlertTriangle size={14} /><AlertDescription id={migration.id + "-prerequisite"}>{migration.executeUnavailableReason}</AlertDescription>
            </Alert>}
              <div className="form-actions">
                <Button type="button" variant="outline" size="sm" disabled={running || pending !== null} onClick={() => void start(migration, "dry-run")}>
                  {running && job.mode === "dry-run" ? <Loader size={14} className="spin" /> : <Search size={14} />} Dry run
                </Button>
                <Button type="button" size="sm" disabled={running || pending !== null || !!migration.executeUnavailableReason}
                  aria-describedby={migration.executeUnavailableReason ? migration.id + "-prerequisite" : undefined} onClick={() => void start(migration, "execute")}>
                  {running && job.mode === "execute" ? <Loader size={14} className="spin" /> : <Play size={14} />} Execute
                </Button>
              </div>
            {running && <p className={styles.status} role="status">Running {job.mode === "execute" ? "key rotation" : "dry run"}…</p>}
            {runError?.id === migration.id && <Alert variant="destructive"><AlertDescription>{runError.message}</AlertDescription></Alert>}
            {job.state === "failed" && (
              <Alert variant="destructive"><AlertCircle size={14} /><AlertDescription>{job.error ?? "The run failed."}</AlertDescription></Alert>
            )}
            {job.report && !running && (
              <div className={styles.report}>
                <p className={styles.summary} role="status">
                  {job.mode === "dry-run" ? "Dry run: " : "Executed: "}{job.report.summary}
                  {job.finishedAt && <span className={styles.time}> {new Date(job.finishedAt).toLocaleString()}</span>}
                </p>
                <details>
                <summary className="cursor-pointer text-sm py-2">Report details</summary>
                <ul>
                  {job.report.items.map((item, index) => {
                    const Icon = STATUS_ICON[item.status];
                    return (
                      <li key={index} className={styles[item.status]}>
                        <Icon size={14} />
                        <div>
                          <strong>{item.label}</strong>
                          {item.detail && <span>{item.detail}</span>}
                        </div>
                      </li>
                    );
                  })}
                </ul>
                </details>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
