import { useState } from "react";
import type { ProjectEnvFile } from "../api/types";
import { useConfirm } from "./ConfirmDialog";
import { EnvEditor } from "./EnvEditor";
import { Button } from "./ui/button";
import { Panel } from "./ui/panel";

/** The variables editor over another page, for the new-project setup. */
export function EnvManagerDialog({ projectId, projectName, envFiles, onEnvFilesChange, onClose, initialPath }: {
  projectId: number; projectName: string; envFiles: ProjectEnvFile[]; onEnvFilesChange: (files: ProjectEnvFile[]) => void; onClose: () => void; initialPath?: string;
}) {
  const confirm = useConfirm();
  const [edited, setEdited] = useState(false);
  async function close() {
    if (edited && !(await confirm({ title: "Close without saving?", description: "The variables you changed are not saved.", confirmLabel: "Discard changes", cancelLabel: "Keep editing", destructive: true }))) return;
    onClose();
  }
  return (
    <Panel open onOpenChange={() => void close()} size="wide" title={`Variables of ${projectName}`} footer={<Button type="button" variant="outline" onClick={() => void close()}>Close</Button>}>
      <EnvEditor projectId={projectId} files={envFiles} onFilesChange={onEnvFilesChange} initialPath={initialPath} onEditedChange={setEdited} />
    </Panel>
  );
}
