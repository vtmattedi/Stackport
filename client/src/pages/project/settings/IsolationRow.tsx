import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "../../../api/client";
import type { IngressIsolationResult } from "../../../api/types";
import { Button } from "../../../components/ui/button";
import { notify } from "../../../lib/notify";
import { queryKeys } from "../../../lib/queryKeys";
import { useProjectPage } from "../ProjectContext";
import { SwitchRow } from "./parts";
import styles from "./Settings.module.scss";

/** A network of the project's own. The change is made while the request waits: nginx's config only changes after the
 *  new route has been seen working from inside nginx, and everything is put back if it cannot be, so the steps that
 *  were taken are shown either way. */
export function IsolationRow() {
  const { instance, setInstance } = useProjectPage();
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<IngressIsolationResult | null>(null);
  const queryClient = useQueryClient();

  async function toggle(enabled: boolean, retryCleanup = false) {
    setSaving(true);
    setResult(null);
    try {
      const outcome = await api.setProjectIngressIsolation(instance.id, enabled, retryCleanup);
      setResult(outcome);
      setInstance((current) => current && { ...current, ingressIsolated: outcome.isolated });
      if (outcome.ok) notify.success(enabled ? "It is on its own network." : "It is back on the shared network.");
      else notify.error(new Error(outcome.reason ?? "The change was not made"), outcome.cleanupPending ? "The old network is still there" : "The network was not changed");
      void queryClient.invalidateQueries({ queryKey: queryKeys.project(instance.id) });
    } catch (err) {
      notify.error(err, "Could not change the project's network");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <SwitchRow title="Its own network" checked={instance.ingressIsolated} disabled={saving} onChange={(on) => void toggle(on)}
        hint="Off, projects with a hostname share one network and can reach each other's containers. On, only the proxy reaches these. It changes at once: the project has to be running, and nothing changes if the new route does not work." />
      {result && <div role="status" className={styles.steps}>
        <p>{result.reason ?? "What was done"}</p>
        <ul>{result.steps.map((step, index) => <li key={index}>{step}</li>)}</ul>
        {result.cleanupPending && <Button type="button" variant="outline" size="sm" disabled={saving} onClick={() => void toggle(false, true)}>Remove the old network again</Button>}
      </div>}
    </>
  );
}
