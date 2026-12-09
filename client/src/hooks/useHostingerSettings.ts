import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";

export const hostingerSettingsKey = ["hostinger-settings"] as const;

export function useHostingerSettings() {
  return useQuery({ queryKey: hostingerSettingsKey, queryFn: api.getHostinger, refetchInterval: 60_000 });
}
