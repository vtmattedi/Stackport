import { useEffect, useState } from "react";
import type { LocalStatusReport } from "../api/types";
import { useSocket } from "../context/SocketContext";
import { homeFreshness } from "../lib/homeStatus";

export function useHomeStatus() {
  const { connected, subscribe, unsubscribe } = useSocket();
  const [last, setLast] = useState<{ report: LocalStatusReport; at: number } | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [, setTick] = useState(0);
  useEffect(() => {
    function receive(report: LocalStatusReport | null) {
      setUnavailable(report === null);
      setConfirmed(report !== null);
      if (report) setLast({ report, at: Date.now() });
    }
    subscribe("home", receive);
    const timer = window.setInterval(() => setTick((tick) => tick + 1), 5_000);
    return () => {
      unsubscribe("home", receive);
      window.clearInterval(timer);
    };
  }, [subscribe, unsubscribe]);
  useEffect(() => {
    if (!connected) setConfirmed(false);
  }, [connected]);

  const freshness = last ? homeFreshness(last.report, last.at, Date.now(), !connected || !confirmed || unavailable)
    : { age: null, stale: true, hostStale: true };
  return { report: last?.report, connected, unavailable, ...freshness };
}
