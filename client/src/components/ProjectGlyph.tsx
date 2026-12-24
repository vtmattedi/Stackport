import { cn } from "../lib/utils";
import type { ProjectStatusKind } from "../lib/projectStatus";
import styles from "./ProjectGlyph.module.scss";

const TONE: Record<ProjectStatusKind, string> = {
  ready: styles.ready, down: styles.down, problem: styles.problem, starting: styles.starting,
  paused: styles.idle, "not-deployed": styles.idle, unknown: styles.idle,
};

const MAX_PLATES = 4;

/**
 * The logo's stacked plates, one per container. A project that is down has its top plate
 * knocked loose and hollow, so the state does not depend on telling red from green.
 * Always shown beside the state in words, so it is hidden from screen readers.
 */
export function ProjectGlyph({ status, plates = 1, size = 30, className }: { status: ProjectStatusKind; plates?: number; size?: number; className?: string }) {
  const count = Math.max(1, Math.min(MAX_PLATES, plates));
  const top = 21 - count * 7;
  return (
    <svg className={cn(styles.glyph, TONE[status], className)} width={size} height={size} viewBox={`0 ${top} 37 ${count * 7 + 17}`} aria-hidden="true">
      {Array.from({ length: count }, (_, index) => {
        const y = 24 - index * 7;
        const loose = status === "down" && index === count - 1;
        return (
          <g key={index} transform={loose ? "translate(5 0)" : undefined}>
            <path d={`M2 ${y}l14 7 14-7v3l-14 7-14-7z`} className={styles.edge} />
            <path d={`M16 ${y - 7}l14 7-14 7-14-7z`} className={cn(styles.face, loose && styles.hollow)} />
          </g>
        );
      })}
    </svg>
  );
}
