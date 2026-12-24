import { useEffect, useState } from "react";
import { FileText, Loader, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { Button } from "./ui/button";
import { api, ApiError } from "../api/client";
import { useCloseWatcher } from "../hooks/useCloseWatcher";
import { ComposeRepairDialog } from "./ComposeRepairDialog";

interface ComposeFileDialogProps {
  projectId: number;
  projectName: string;
  onClose: () => void;
}

export function ComposeFileDialog({ projectId, projectName, onClose }: ComposeFileDialogProps) {
  const [fileName, setFileName] = useState("");
  const [content, setContent] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [reviewOpen, setReviewOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    api.getProjectComposeFileContent(projectId)
      .then((result) => {
        if (cancelled) return;
        setFileName(result.fileName);
        setContent(result.content);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof ApiError ? err.message : "Failed to load compose file");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  // The review that replaces this dialog has its own.
  useCloseWatcher(!reviewOpen, onClose);

  if (reviewOpen) return <ComposeRepairDialog projectId={projectId} onClose={() => setReviewOpen(false)} />;

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="confirm-backdrop">
          <Dialog.Content className="shell-panel" aria-describedby={undefined}>
            <Dialog.Title className="sr-only">{fileName || "docker-compose.yml"} · {projectName}</Dialog.Title>
            <div className="shell-header">
              <FileText size={14} aria-hidden="true" />
              <span className="shell-header-title mono">{fileName || "docker-compose.yml"}</span>
              {loading && <Loader size={12} className="spin" />}
              <Button type="button" variant="outline" size="sm" onClick={() => setReviewOpen(true)}>Review Compose fix</Button>
              <Dialog.Close asChild>
                <Button type="button" variant="ghost" size="icon-xs" title="Close" aria-label="Close">
                  <X size={12} />
                </Button>
              </Dialog.Close>
            </div>
            <div style={{ minHeight: 0, overflow: "auto", background: "var(--bg)" }}>
              {error ? (
                <div className="alert alert-error" style={{ margin: 12 }}>{error}</div>
              ) : (
                <pre className="output-block mono" style={{ margin: 0, maxHeight: "none", border: "none", borderRadius: 0 }}>
                  {content ?? (loading ? "Loading..." : "")}
                </pre>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
