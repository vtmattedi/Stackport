import type { ProjectEnvFile } from "../api/types";
import { EnvEditor } from "./EnvEditor";
import { Button } from "./ui/button";
import { Panel } from "./ui/panel";

/** The variables editor over another page, for the new-project setup. */
export function EnvManagerDialog({ projectId, projectName, envFiles, onEnvFilesChange, onClose, initialPath }: {
  projectId: number; projectName: string; envFiles: ProjectEnvFile[]; onEnvFilesChange: (files: ProjectEnvFile[]) => void; onClose: () => void; initialPath?: string;
}) {
  return (
    <Panel open onOpenChange={onClose} size="wide" title={`Variables of ${projectName}`} footer={<Button type="button" variant="outline" onClick={onClose}>Close</Button>}>
      <EnvEditor projectId={projectId} files={envFiles} onFilesChange={onEnvFilesChange} initialPath={initialPath} />
    </Panel>
  );
}
