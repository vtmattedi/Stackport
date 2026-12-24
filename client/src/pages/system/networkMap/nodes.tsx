import { Handle, Position, useStore, type NodeProps } from "@xyflow/react";
import { AlertTriangle } from "lucide-react";
import type { CardNode } from "./layout";
import styles from "./NetworkMap.module.scss";

/** Zoomed out this far, cards and boxes show only their names, large enough to read. */
const useCompact = () => useStore((s) => s.transform[2] < 0.55);

const handles = (
  <>
    <Handle type="target" position={Position.Top} className={styles.handle} isConnectable={false} />
    <Handle type="source" position={Position.Bottom} className={styles.handle} isConnectable={false} />
  </>
);

const classes = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(" ");

function Card({ data }: NodeProps<CardNode>) {
  const compact = useCompact();
  return (
    <>
      {handles}
      <button type="button" className={classes(styles.card, data.severity === "error" && styles.cardError, data.severity === "warning" && styles.cardWarning, data.dimmed && styles.dimmed, compact && styles.compact)}>
        <span className={styles.cardTitle}>
          <span className={classes(styles.dot, data.state === "up" && styles.dotUp, data.state === "down" && styles.dotDown)} />
          <span className={styles.ellipsis}>{data.title}</span>
          {(data.severity === "warning" || data.severity === "error") && <AlertTriangle size={13} aria-label={data.severity} className={data.severity === "error" ? styles.iconError : styles.iconWarning} />}
        </span>
        {!compact && data.lines.map((line, i) => <span key={i} className={styles.cardLine}>{line}</span>)}
      </button>
    </>
  );
}

function Box({ data }: NodeProps<CardNode>) {
  const compact = useCompact();
  return (
    <div className={classes(styles.group, data.dimmed && styles.dimmed)}>
      <button type="button" className={classes(styles.groupHead, compact && styles.compact)}>
        <span className={classes(styles.cardTitle, styles.ellipsis)}>{data.title}</span>
        {!compact && <span className={styles.cardLine}>{data.lines[0]}</span>}
      </button>
    </div>
  );
}

function Bus({ data }: NodeProps<CardNode>) {
  return (
    <button type="button" className={classes(styles.bus, data.dimmed && styles.dimmed)}>
      {data.title} · {data.lines[0]}
    </button>
  );
}

export const nodeTypes = { card: Card, box: Box, cluster: Box, bus: Bus };
