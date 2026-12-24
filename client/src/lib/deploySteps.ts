import type { BuildPhase } from "../api/types";

export type StepState = "done" | "now" | "next" | "failed";
export interface DeployStep { id: "fetch" | "build" | "start" | "health" | "run"; label: string; state: StepState }

export interface DeployStepInput {
  /** The kind of run: a restart has nothing to fetch or build. */
  kind: string;
  phase: BuildPhase | null;
  /** The project has a health check, so the run waits for it to pass. */
  healthCheck: boolean;
  log: string;
  /** Null while it runs. */
  ok: boolean | null;
}

const HEALTH_LINE = /health check/i;
const PHASE_STEP: Record<BuildPhase, DeployStep["id"]> = {
  preparing: "fetch", pulling: "build", building: "build", deploying: "start", starting: "start",
};

/** Kinds that go through these steps. Anything else, such as a backup or a stop, is one step. */
const STAGED = new Set(["deploy", "compose", "recreate", "force-rebuild", "upload", "build", "restart", "rollback", "pull", "redeploy-service"]);

/** What a deploy goes through, and how far it is. Only steps the server reports are listed. */
export function deploySteps({ kind, phase, healthCheck, log, ok }: DeployStepInput): DeployStep[] {
  if (!STAGED.has(kind)) return [{ id: "run", label: "Run", state: ok === null ? "now" : ok ? "done" : "failed" }];
  const steps: { id: DeployStep["id"]; label: string }[] = [
    ...(kind === "deploy" || kind === "pull" || kind === "rollback" || kind === "upload" ? [{ id: "fetch" as const, label: "Fetch" }] : []),
    ...(kind === "restart" || kind === "pull" ? [] : [{ id: "build" as const, label: "Build" }]),
    ...(kind === "pull" || kind === "build" ? [] : [{ id: "start" as const, label: "Start" }]),
    ...(healthCheck && kind !== "pull" && kind !== "build" ? [{ id: "health" as const, label: "Health" }] : []),
  ];
  const reached = healthCheck && HEALTH_LINE.test(log) ? "health" : PHASE_STEP[phase ?? "preparing"];
  // A phase whose step this kind of run does not have counts as its first step.
  const at = Math.max(0, steps.findIndex((step) => step.id === reached));
  return steps.map((step, index) => ({
    ...step,
    state: ok === true ? "done" : index < at ? "done" : index > at ? "next" : ok === false ? "failed" : "now",
  }));
}

/** The lines of a failed run that say why: the last ones that mention an error, or simply the last ones. */
export function failureLines(log: string, count = 4): string[] {
  const lines = log.split("\n").map((line) => line.trimEnd()).filter((line) => line.trim());
  const errors = lines.filter((line) => /\b(error|failed|cannot|denied|not found|unable|refused|exit(ed)? (with )?code [1-9]\d*)\b/i.test(line));
  return (errors.length > 0 ? errors : lines).slice(-count);
}
