import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CheckCircle2, Download, FileDiff, Loader, X } from "lucide-react";
import { Dialog } from "radix-ui";
import { api, ApiError } from "../api/client";
import { useCloseWatcher } from "../hooks/useCloseWatcher";
import { Button } from "./ui/button";
import styles from "./ComposeRepairDialog.module.scss";

function downloadPatch(fileName: string, patch: string) {
  const url = URL.createObjectURL(new Blob([patch], { type: "text/x-diff;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${fileName}.patch`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ComposeRepairDialog({ projectId, onClose }: { projectId: number; onClose: () => void }) {
  const [reviewedConfirmationId, setReviewedConfirmationId] = useState<string | null>(null);
  const preview = useQuery({
    queryKey: ["project", projectId, "compose-repair"],
    queryFn: () => api.previewComposeRepair(projectId),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const publish = useMutation({ mutationFn: (id: string) => api.publishComposeRepair(projectId, id) });
  const data = preview.data;
  const confirmationId = data?.confirmationId;
  const routeReviewed = !!confirmationId && reviewedConfirmationId === confirmationId;

  function refresh() {
    setReviewedConfirmationId(null);
    publish.reset();
    void preview.refetch();
  }

  const dismiss = () => { if (!publish.isPending) onClose(); };
  useCloseWatcher(true, dismiss);

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) dismiss(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="confirm-backdrop">
          <Dialog.Content className={styles.dialog} onEscapeKeyDown={(event) => { if (publish.isPending) event.preventDefault(); }}>
            <header className={styles.header}>
              <FileDiff size={18} aria-hidden="true" />
              <Dialog.Title>Review Compose fix</Dialog.Title>
              <Dialog.Close asChild>
                <Button type="button" size="icon-sm" variant="ghost" aria-label="Close" disabled={publish.isPending}><X size={16} /></Button>
              </Dialog.Close>
            </header>
            <div className={styles.body}>
              <Dialog.Description className={styles.description}>
                {data?.branch
                  ? <><span className="mono">{data.repository}</span> on <strong>{data.branch}</strong> · <span className="mono">{data.head?.slice(0, 7)}</span></>
                  : data?.fileName ?? "Check the project's selected Compose file."}
              </Dialog.Description>
              {preview.isFetching && <div className={styles.status} role="status"><Loader size={15} className="spin" /> Preparing the diff…</div>}
              {preview.isError && <div className="alert alert-error" role="alert">
                {preview.error instanceof ApiError ? preview.error.message : "Couldn't load the Compose repair."}
              </div>}
              {publish.isSuccess && <div className="alert alert-success" role="status">
                Published to <strong>{data?.branch}</strong>. <a href={publish.data.commitUrl} target="_blank" rel="noreferrer">View commit {publish.data.commitSha.slice(0, 7)} on GitHub</a>
              </div>}
              {data && !preview.isFetching && !preview.isError && <>
                {data.note && <p>{data.note}</p>}
                {data.patch && <>
                  <p>These services will stop publishing host ports. For services that need public access, use a Stackport hostname or TCP exposure.</p>
                  <ul className={styles.targets}>
                    {data.changes.map(({ service, containerPorts }) => (
                      <li key={service}><strong>{service}</strong> · {containerPorts.map((port) => `${port}/tcp`).join(", ")}</li>
                    ))}
                  </ul>
                  <pre className={styles.diff} tabIndex={0} aria-label={`Proposed patch for ${data.fileName}`}>
                    {data.patch.split("\n").map((line, index) => (
                      <span key={index} className={line.startsWith("+") ? styles.add : line.startsWith("-") ? styles.remove : undefined}>{line}{"\n"}</span>
                    ))}
                  </pre>
                  {data.validation?.ok && <div className={styles.status}><CheckCircle2 size={15} /> Passed Docker Compose validation and Stackport policy checks.</div>}
                  {data.validation && !data.validation.ok && <div className="alert alert-error" role="alert">
                    <strong>The fix needs more changes before it can be published.</strong>
                    <ul>{data.validation.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>
                  </div>}
                  {data.publishUnavailable && <p className={styles.description}>{data.publishUnavailable}</p>}
                  {confirmationId && !publish.isSuccess && !publish.isError && <label className={styles.confirmRoute}>
                    <input type="checkbox" checked={routeReviewed} onChange={(event) => setReviewedConfirmationId(event.target.checked ? confirmationId : null)} disabled={publish.isPending} />
                    <span>I’ve checked how these services should be reached. This commit may trigger the project’s automatic deployment.</span>
                  </label>}
                </>}
              </>}
              {publish.isError && <div className="alert alert-error" role="alert">
                {publish.error instanceof ApiError ? publish.error.message : "GitHub did not confirm the commit."}
              </div>}
            </div>
            <footer className={styles.actions}>
              {data?.patch && <Button type="button" variant="outline" size="sm" onClick={() => downloadPatch(data.fileName, data.patch!)}>
                <Download size={14} /> Download patch
              </Button>}
              {(preview.isError || publish.isError) && <Button type="button" variant="outline" size="sm" onClick={refresh} disabled={preview.isFetching}>Refresh preview</Button>}
              {confirmationId && !publish.isSuccess && !publish.isError && <Button type="button" size="sm"
                disabled={!routeReviewed || preview.isFetching || preview.isError || publish.isPending}
                onClick={() => publish.mutate(confirmationId)}>
                {publish.isPending ? "Committing…" : "Commit to pinned branch"}
              </Button>}
            </footer>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
