import { useState } from "react";
import { FolderSearch, Loader } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "../../api/client";
import type { ProjectRepoFolderScanResult } from "../../api/types";
import { useConfirm } from "../../components/ConfirmDialog";
import { Button } from "../../components/ui/button";
import { notify } from "../../lib/notify";
import styles from "./Server.module.scss";

/** Folders on disk that belong to no project, or carry an old name. */
export function DeployFolders() {
  const confirm = useConfirm();
  const [scan, setScan] = useState<ProjectRepoFolderScanResult | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const problems = scan ? scan.missingProjectFolders.length + scan.orphanFolders.length + scan.nameMismatches.length : 0;

  async function check() {
    setBusy("scan");
    setError("");
    try { setScan(await api.scanProjectRepoFolders()); }
    catch (failure) { setError(failure instanceof Error ? failure.message : "The folders could not be checked."); }
    finally { setBusy(""); }
  }

  async function change(key: string, title: string, work: () => Promise<{ ok: boolean; text?: string }>, done: string) {
    setBusy(key);
    try {
      const result = await work();
      if (!result.ok) throw new Error(result.text || "No reason was given.");
      notify.success(done);
      setScan(await api.scanProjectRepoFolders());
    } catch (failure) {
      notify.error(failure, title);
    } finally {
      setBusy("");
    }
  }

  async function remove(path: string, folder: string) {
    if (await confirm({ title: `Delete ${folder}?`, description: "The folder and everything in it is gone for good.", confirmLabel: "Delete folder", destructive: true }))
      await change(path, `${folder} was not deleted`, async () => { const result = await api.cleanupOrphanFolder(path); return { ok: result.ok, text: result.log }; }, `${folder} deleted.`);
  }

  async function rename(id: number, path: string, folder: string, expected: string) {
    if (await confirm({ title: `Rename ${folder} to ${expected}?`, description: "Containers still running from the old folder stop first. Deploy the project afterwards to start it again.", confirmLabel: "Stop and rename", destructive: true }))
      await change(path, `${folder} was not renamed`, async () => { const result = await api.renameRepoFolder(id, folder); return { ok: result.ok, text: result.message }; }, `Renamed to ${expected}.`);
  }

  return (
    <section className={styles.block} aria-labelledby="folders-heading">
      <header>
        <div><h2 id="folders-heading">Project folders</h2><p>{!scan ? "Look for folders left behind by projects that were removed or renamed." : problems === 0 ? "Every folder belongs to a project." : `${problems} folder${problems === 1 ? " does" : "s do"} not match a project.`}</p></div>
        <Button type="button" variant="outline" disabled={!!busy} onClick={() => void check()}>{busy === "scan" ? <Loader size={14} className="spin" /> : <FolderSearch size={14} />}{scan ? "Check again" : "Check folders"}</Button>
      </header>
      {error && <p role="alert" className="text-destructive!">{error}</p>}
      {scan && problems > 0 && <div>
        {scan.missingProjectFolders.map((item) => (
          <div key={item.projectId} className={styles.setting}><span><Link className="ext-link" to={`/instances/${item.projectId}`}>{item.name}</Link><small>Its folder <span className="mono">{item.expectedFolder}</span> is missing. Deploying the project makes it again.</small></span></div>
        ))}
        {scan.orphanFolders.map((item) => (
          <div key={item.path} className={styles.setting}><span className="mono">{item.folder}<small>{item.hasCompose ? "No project uses it, but it has a Compose file: check on the server that nothing runs from it before you delete it" : "No project uses it"}</small></span>
            {!item.hasCompose && <Button type="button" variant="outline-destructive" size="sm" disabled={!!busy} onClick={() => void remove(item.path, item.folder)}>{busy === item.path && <Loader size={14} className="spin" />}Delete</Button>}</div>
        ))}
        {scan.nameMismatches.map((item) => (
          <div key={item.path} className={styles.setting}><span className="mono">{item.folder}<small>{item.projectId ? <>Belongs to <Link className="ext-link" to={`/instances/${item.projectId}`}>{item.projectName}</Link>, which now expects {item.expectedFolder}</> : "Its project was not found"}</small></span>
            {item.projectId && item.expectedFolder && <Button type="button" variant="outline" size="sm" disabled={!!busy} onClick={() => void rename(item.projectId!, item.path, item.folder, item.expectedFolder!)}>{busy === item.path && <Loader size={14} className="spin" />}Rename</Button>}</div>
        ))}
      </div>}
    </section>
  );
}
