import { Link } from "react-router-dom";
import { CircleCheck } from "lucide-react";
import type { Instance } from "../../api/types";
import { useDeployPanel } from "../../components/deploy/DeployPanel";
import { TimeAgo } from "../../components/TimeAgo";
import { Button } from "../../components/ui/button";
import type { Need } from "../../lib/overview";
import { cn } from "../../lib/utils";
import styles from "./Overview.module.scss";

/** What is wrong now, each with the buttons that deal with it. */
export function NeedsYou({ needs, stale, instances }: { needs: Need[]; stale: boolean; instances: Instance[] }) {
  const openPanel = useDeployPanel();
  return (
    <section className={cn(styles.card, styles.needs)} data-quiet={needs.length === 0 || undefined} aria-labelledby="needs-heading">
      <header><h2 id="needs-heading">Needs you</h2>{needs.length > 0 && <span>{stale ? "when last seen" : needs.length}</span>}</header>
      {needs.length === 0
        ? <p className={styles.calm}><CircleCheck size={18} />{stale ? "Nothing was wrong when last seen." : "Nothing right now."}</p>
        : <ul>{needs.map((need) => {
          const instance = instances.find(({ id }) => id === need.instanceId);
          return <li key={need.id}>
            <strong data-critical={need.critical || undefined}>{need.title}</strong>
            {need.since && <span className={styles.since}><TimeAgo ts={need.since} /></span>}
            {need.details.map((detail) => <p key={detail}>{detail}</p>)}
            <div>
              {need.actions.map((action, index) => {
                const variant = index === 0 && need.critical ? "default" : "outline";
                if ("to" in action) return <Button key={action.label} asChild size="sm" variant={variant}><Link to={action.to}>{action.label}</Link></Button>;
                return instance && <Button key={action.label} type="button" size="sm" variant={variant} disabled={instance.paused}
                  onClick={() => openPanel({ mode: action.run, instance })}>{action.label}</Button>;
              })}
            </div>
          </li>;
        })}</ul>}
    </section>
  );
}
