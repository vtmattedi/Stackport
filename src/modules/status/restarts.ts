import { execFile } from "child_process";

/**
 * Finds containers that keep restarting. `docker ps` shows a container between two crashes as "Up 3 seconds", which looks fine; the count
 * Docker keeps does not. Only containers that are restarting, or came up in the last few minutes, are asked about, so a quiet server
 * costs nothing.
 */

const WINDOW_MS = 10 * 60_000;
/** This many restarts within the window are a loop; one or two can be a slow dependency at start-up. */
export const LOOP_RESTARTS = 3;

export interface RestartLoop { count: number; minutes: number }
export interface Candidate { id: string; state: string; status: string }
interface Sample { at: number; count: number }
type Inspect = (ids: string[]) => Promise<string>;

const inspectRestarts: Inspect = (ids) => new Promise((resolve) => {
  // One container that vanished makes the command fail, but the others are still printed.
  execFile("docker", ["inspect", "--type", "container", "--format", "{{.Id}} {{.RestartCount}} {{.Created}}", "--", ...ids], { timeout: 10_000, maxBuffer: 1024 * 1024 },
    (_err, stdout) => resolve(stdout));
});

/** "Restarting (1) 4 seconds ago", "Up 12 seconds", "Up About a minute", "Up 9 minutes": up for less than the window. */
export function cameUpLately({ state, status }: Candidate): boolean {
  if (state === "restarting") return true;
  if (state !== "running") return false;
  if (/^Up (less than a second|\d+ seconds?|about a minute)\b/i.test(status)) return true;
  const minutes = /^Up (\d+) minutes?\b/i.exec(status);
  return minutes !== null && Number(minutes[1]) <= WINDOW_MS / 60_000;
}

export class RestartWatcher {
  private samples = new Map<string, Sample[]>();

  constructor(private readonly inspect: Inspect = inspectRestarts) {}

  /** The loops among these containers, by the id given. */
  async loops(containers: Candidate[], now: number = Date.now()): Promise<Map<string, RestartLoop>> {
    const candidates = containers.filter((container) => /^[a-f0-9]{12,64}$/i.test(container.id) && cameUpLately(container));
    const wanted = new Map(candidates.map((container) => [container.id.slice(0, 12), container.id]));
    for (const id of [...this.samples.keys()]) if (!wanted.has(id)) this.samples.delete(id);
    const loops = new Map<string, RestartLoop>();
    if (wanted.size === 0) return loops;

    for (const line of (await this.inspect([...wanted.values()])).split("\n")) {
      const parsed = /^([a-f0-9]{12,64}) (\d+) (\S+)/i.exec(line.trim());
      const id = parsed?.[1]?.slice(0, 12);
      if (!parsed || !id || !wanted.has(id)) continue;
      const count = Number(parsed[2]);
      const created = Date.parse(parsed[3]!);
      let samples = this.samples.get(id);
      // The count restarts from 0 when a person starts the container again.
      if (samples && samples.at(-1)!.count > count) samples = undefined;
      // First seen: a young container's restarts are all recent; an older one's could be from last month, so counting starts here.
      samples ??= [Number.isFinite(created) && now - created < WINDOW_MS ? { at: Math.min(created, now), count: 0 } : { at: now, count }];
      samples.push({ at: now, count });
      // Keep the newest sample from before the window as the baseline.
      while (samples.length > 2 && samples[1]!.at <= now - WINDOW_MS) samples.shift();
      this.samples.set(id, samples);
      const restarts = count - samples[0]!.count;
      if (restarts >= LOOP_RESTARTS) loops.set(wanted.get(id)!, { count: restarts, minutes: Math.max(1, Math.round((now - samples[0]!.at) / 60_000)) });
    }
    return loops;
  }
}

export const restartWatcher = new RestartWatcher();
