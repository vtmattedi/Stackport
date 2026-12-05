type Source = "host" | "docker" | "projectResources" | "ingressRequests";
export interface Observation { lastSuccessAt: string | null; lastAttemptAt: string | null; error: string | null }
const observations = new Map<Source, Observation>();
const sources: Source[] = ["host", "docker", "projectResources", "ingressRequests"];

export function recordTelemetry(source: Source, error: string | null): void {
  const now = new Date().toISOString();
  observations.set(source, { lastAttemptAt: now, lastSuccessAt: error ? observations.get(source)?.lastSuccessAt ?? null : now, error });
}

export function telemetryHealth(): Record<string, Observation> {
  return Object.fromEntries(sources.map((source) => [source, observations.get(source) ?? { lastAttemptAt: null, lastSuccessAt: null, error: null }]));
}
