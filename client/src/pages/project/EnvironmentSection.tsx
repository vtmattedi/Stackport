import { useState } from "react";
import { FileText, KeyRound } from "lucide-react";
import { Link } from "react-router-dom";
import type { Instance } from "../../api/types";
import { EnvManagerDialog } from "../../components/EnvManagerDialog";
import { Alert, AlertDescription } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { Stack } from "../../components/ui/stack";
import { Hint, Prose } from "../../components/ui/text";
import { useSystemSelector } from "../../context/SystemContext";
import { useProjectEnvFiles } from "./useProjectData";

export function EnvironmentSection({ project }: { project: Instance }) {
  const inherited = project.envMode === "shared_primary";
  const primaryId = useSystemSelector((snap) => snap.projects?.find((item) => item.id === project.projectId)?.primaryInstanceId ?? null);
  const [files, setFiles, loading, error] = useProjectEnvFiles(project.id, !inherited);
  const [editor, setEditor] = useState<{ path?: string } | null>(null);

  return <>
    <section className="card" aria-labelledby="project-environment-heading">
      <h2 id="project-environment-heading" className="card-title"><KeyRound size={14} />Environment files</h2>
      {inherited ? <Stack gap={3}>
        <Prose>This instance reads the primary instance's managed environment files each time it deploys. They are read-only here.</Prose>
        <Hint>Changes to those files apply to this instance on its next deploy. Edit the files on the primary instance.</Hint>
        <div className="form-actions"><Button asChild variant="outline"><Link to={`/instances/${primaryId ?? project.projectId}/environment`}>Open primary environment</Link></Button></div>
      </Stack> : <Stack gap={3}>
        <Prose>{!project.isPrimary
          ? "This instance has its own managed environment files. Changes here apply only to this instance."
          : "Stackport writes these managed files to the project at deploy time."}</Prose>
        {loading ? <Hint role="status">Loading environment files…</Hint>
          : error ? <Alert variant="destructive"><AlertDescription>{error.message}</AlertDescription></Alert>
            : <>
              {files.length === 0 ? <Hint>No managed environment files yet.</Hint> : (
                <ul className="grid gap-2">
                  {files.map((file) => (
                    <li key={file.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-border p-3">
                      <div>
                        <span className="mono wrap-anywhere">{file.relativePath}</span>
                        <div className="muted-text">{file.unreadable ? "Could not decrypt values" : `${file.variables.length} saved variables`}</div>
                      </div>
                      <Button type="button" variant="outline" size="sm" onClick={() => setEditor({ path: file.relativePath })} aria-label={`Open ${file.relativePath}`}>Open file</Button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="form-actions">
                <Button type="button" onClick={() => setEditor({})}><FileText size={14} />Open environment editor</Button>
              </div>
            </>}
      </Stack>}
    </section>
    {editor && !inherited && <EnvManagerDialog projectId={project.id} projectName={project.name} envFiles={files}
      onEnvFilesChange={setFiles} initialPath={editor.path} onClose={() => setEditor(null)} />}
  </>;
}
