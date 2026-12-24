import { useEffect, useState } from "react";
import { api } from "../../../api/client";
import type { NetworkGroupView } from "../../../api/types";
import { Field } from "../../../components/ui/field";
import { Input } from "../../../components/ui/input";
import { Hint } from "../../../components/ui/text";
import { notify } from "../../../lib/notify";
import { useProjectPage } from "../ProjectContext";
import { useSettingsDraft } from "./drafts";
import { SwitchRow } from "./parts";
import styles from "./Settings.module.scss";

/** Lets the project's services be reached by other projects in the same network group, by a
 *  hostname that carries the project's id (`db.p7`). Separate from the project list's grouping:
 *  nothing is shared until a service is switched on here. */
export function NetworkGroup() {
  const { instance } = useProjectPage();
  const [view, setView] = useState<NetworkGroupView | null>(null);
  const [failed, setFailed] = useState("");
  const [group, setGroup] = useState("");
  const [services, setServices] = useState<string[]>([]);

  function load(next: NetworkGroupView) {
    setView(next);
    setGroup(next.group ?? "");
    setServices(next.services);
  }

  useEffect(() => {
    let cancelled = false;
    api.getProjectNetworkGroup(instance.id).then((next) => { if (!cancelled) load(next); }).catch((error: Error) => { if (!cancelled) setFailed(error.message); });
    return () => { cancelled = true; };
  }, [instance.id]);

  useSettingsDraft("network-group", {
    changed: view !== null && (group.trim().toLowerCase() !== (view.group ?? "") || services.join() !== view.services.join()),
    save: async () => {
      const next = await api.setProjectNetworkGroup(instance.id, group, services);
      load(next);
      if (next.applied === false) notify.error(new Error(next.warning ?? "Docker could not be reached"), "Saved, but the running containers did not get it. The next deploy applies it");
    },
    discard: () => { if (view) load(view); },
  });

  function toggle(service: string, on: boolean) {
    setServices((current) => (on ? [...new Set([...current, service])].sort() : current.filter((s) => s !== service)));
  }

  return (
    <>
      <Field label="Network group" htmlFor="network-group" optional error={failed || undefined}
        hint="Projects in the same group can reach the services each one shares, without a public hostname. Lowercase letters, digits, - and _.">
        <Input id="network-group" className="max-w-sm" placeholder="shop" value={group} maxLength={40} disabled={!view} autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(event) => setGroup(event.target.value)} />
      </Field>
      {group.trim() !== "" && view && (
        <div className="grid gap-3">
          <h3 className={styles.subhead}>Services to share</h3>
          {view.availableServices.length === 0 && <Hint>None found. Pull the project and choose its Compose file first.</Hint>}
          {view.availableServices.map((service) => (
            <SwitchRow key={service} title={<span className="mono">{service}</span>} hint={<>The others reach it at <span className="mono">{service}.p{instance.id}</span>, and it reaches theirs.</>}
              checked={services.includes(service)} onChange={(on) => toggle(service, on)} />
          ))}
        </div>
      )}
      {view && view.peers.length > 0 && (
        <div>
          <h3 className={styles.subhead}>Also in this group</h3>
          <ul>{view.peers.map((peer) => <li key={peer.projectId} className="text-sm">{peer.name}: <span className="text-[var(--dim)]">{peer.hostnames.length ? peer.hostnames.map((item) => item.hostname).join(", ") : "shares nothing yet"}</span></li>)}</ul>
        </div>
      )}
    </>
  );
}
