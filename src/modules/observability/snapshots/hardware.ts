import * as os from "os";
import { getDatabase } from "../../../config/database";
import { getDockerRootFreeSpaceCached } from "../../../integrations/docker/statusCache";
import { readHostname } from "../hostInfo";


interface SampleRow {
  cpu_percent: number;
  mem_percent: number;
  mem_used_mb: number;
  mem_total_mb: number;
  load1: number;
  net_rx_bps: number | null;
  net_tx_bps: number | null;
  disk_used_pct: number | null;
  sampled_at: string;
}

interface BucketRow {
  bucket: string;
  cpu_avg: number;
  cpu_max: number;
  mem_avg: number;
  mem_max: number;
  load1_avg: number;
  rx_avg: number | null;
  tx_avg: number | null;
  disk_avg: number | null;
}

function rowToSample(r: SampleRow) {
  return {
    cpuPercent: r.cpu_percent,
    memPercent: r.mem_percent,
    memUsedMb: r.mem_used_mb,
    memTotalMb: r.mem_total_mb,
    load1: r.load1,
    netRxBps: r.net_rx_bps,
    netTxBps: r.net_tx_bps,
    diskUsedPct: r.disk_used_pct,
    sampledAt: r.sampled_at,
  };
}

const MIN_HOURS = 1;
const MAX_HOURS = 168; // 7 days, matches sampler retention

function clampHours(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 24;
  return Math.min(Math.max(n, MIN_HOURS), MAX_HOURS);
}

/** Latest sample, bucketed history, and the host facts the UI shows next to them. */
async function buildHardwareSnapshot(hours = 24) {
  const db = getDatabase();
  const clamped = clampHours(hours);

  const latest = db.prepare("SELECT * FROM hardware_samples ORDER BY sampled_at DESC LIMIT 1").get() as SampleRow | undefined;

  const history = db.prepare(`
    SELECT
      datetime((strftime('%s', sampled_at) / 300) * 300, 'unixepoch') AS bucket,
      AVG(cpu_percent) AS cpu_avg,
      MAX(cpu_percent) AS cpu_max,
      AVG(mem_percent) AS mem_avg,
      MAX(mem_percent) AS mem_max,
      AVG(load1) AS load1_avg,
      AVG(net_rx_bps) AS rx_avg,
      AVG(net_tx_bps) AS tx_avg,
      AVG(disk_used_pct) AS disk_avg
    FROM hardware_samples
    WHERE datetime(sampled_at) >= datetime('now', ?)
    GROUP BY bucket
    ORDER BY bucket ASC
  `).all(`-${clamped} hours`) as BucketRow[];

  const disk = await getDockerRootFreeSpaceCached().catch(() => null);
  return {
    cpuCount: os.cpus().length,
    hostname: await readHostname(),
    uptimeS: os.uptime(),
    /** Docker's filesystem; null when it can't be read (data root not mounted). */
    disk: disk?.ok && disk.freeBytes !== null && disk.totalBytes !== null
      ? { freeBytes: disk.freeBytes, totalBytes: disk.totalBytes, path: disk.dockerRoot }
      : null,
    latest: latest ? rowToSample(latest) : null,
    history: history.map((h) => ({
      ts: h.bucket,
      cpuAvg: h.cpu_avg,
      cpuMax: h.cpu_max,
      memAvg: h.mem_avg,
      memMax: h.mem_max,
      load1: h.load1_avg,
      netRxBps: h.rx_avg,
      netTxBps: h.tx_avg,
      diskUsedPct: h.disk_avg,
    })),
  };
}

export type HardwareSnapshot = Awaited<ReturnType<typeof buildHardwareSnapshot>>;

export function getHardwareSnapshot(hours = 24): Promise<HardwareSnapshot> {
  return buildHardwareSnapshot(hours);
}


export { clampHours };
