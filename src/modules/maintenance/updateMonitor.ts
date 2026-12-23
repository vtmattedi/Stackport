import { logger } from "../../shared/logger";
import { checkForUpdates } from "./version";

const FIRST_CHECK_MS = 60_000;
const INTERVAL_MS = 2 * 60 * 60_000;

let first: NodeJS.Timeout | null = null;
let timer: NodeJS.Timeout | null = null;

/** Checks for a newer or withdrawn release every couple of hours, so the console can say so without the operator opening
 *  the Maintenance page. The result lands in the same cache the page's own checks refresh. */
export function startUpdateMonitor(authHeader: () => string | null): void {
  if (timer) return;
  const run = (): void => {
    void checkForUpdates(authHeader())
      .then((check) => { if (!check.ok) logger.info({ reason: check.error }, "update.check-unavailable"); })
      .catch((error: unknown) => logger.warn({ err: error }, "update.check-failed"));
  };
  first = setTimeout(run, FIRST_CHECK_MS);
  first.unref();
  timer = setInterval(run, INTERVAL_MS);
  timer.unref();
}

export function stopUpdateMonitor(): void {
  if (first) clearTimeout(first);
  if (timer) clearInterval(timer);
  first = null;
  timer = null;
}
