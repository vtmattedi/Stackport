import { useState } from "react";
import { Loader } from "lucide-react";
import { api } from "../../../api/client";
import { AppSelect } from "../../../components/AppSelect";
import { Button } from "../../../components/ui/button";
import { Field } from "../../../components/ui/field";
import { Panel } from "../../../components/ui/panel";
import { notify } from "../../../lib/notify";
import { PassphraseFields, passphraseReady } from "./Passphrase";
import styles from "./Backups.module.scss";

type What = "full" | "configuration" | "own";

/** One backup, now. With a saved passphrase that is a single press. */
export function BackupNowPanel({ open, onClose, configured, busy, reload }: { open: boolean; onClose: () => void; configured: boolean; busy: boolean; reload: () => Promise<unknown> }) {
  const [picked, setPicked] = useState<What>("full");
  const [passphrase, setPassphrase] = useState("");
  const [repeat, setRepeat] = useState("");
  const [starting, setStarting] = useState(false);
  const what = configured ? picked : "own";

  async function start() {
    setStarting(true);
    try {
      if (what === "own") await api.startFullBackup(passphrase);
      else await api.runScheduledBackup(what);
      setPassphrase("");
      setRepeat("");
      await reload();
      notify.success("Backup started. It shows under Archives.");
      onClose();
    } catch (error) { notify.error(error, "The backup did not start"); }
    finally { setStarting(false); }
  }

  return (
    <Panel open={open} onOpenChange={(next) => { if (!next) onClose(); }} title="Back up now" description="Projects keep running while they are copied."
      footer={<div className={styles.footer}><Button type="button" disabled={starting || (what === "own" ? !passphraseReady(passphrase, repeat) : busy)} onClick={() => void start()}>{starting && <Loader size={14} className="spin" />}Start backup</Button></div>}>
      <div className={styles.form}>
        {configured && <Field label="What to back up" htmlFor="backup-what" hint={what === "own" ? "Kept on this server until you delete it. It is not copied to Backblaze." : "Locked with the saved passphrase, and counted among the copies its schedule keeps."}>
          <AppSelect id="backup-what" value={picked} onValueChange={(value) => setPicked(value as What)} options={[
            { value: "full", label: "Everything" }, { value: "configuration", label: "Settings only" }, { value: "own", label: "Everything, with another passphrase" },
          ]} />
        </Field>}
        {what === "own" ? <PassphraseFields value={passphrase} onChange={setPassphrase} repeat={{ value: repeat, onChange: setRepeat }} />
          : busy && <p role="status" className="text-sm text-[var(--dim)]">Another backup is running. This one can start when it is done.</p>}
      </div>
    </Panel>
  );
}
