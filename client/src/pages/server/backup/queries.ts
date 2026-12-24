import { useQuery } from "@tanstack/react-query";
import { api } from "../../../api/client";

export const useScheduledBackups = () => useQuery({ queryKey: ["backup", "scheduled"], queryFn: api.getScheduledBackups, refetchInterval: 5_000 });
export const useProjectBackups = () => useQuery({ queryKey: ["backup", "scheduled", "project-backups"], queryFn: api.getProjectBackups, refetchInterval: 5_000 });
export const useFullBackups = () => useQuery({
  queryKey: ["backup", "full"], queryFn: api.getFullBackups,
  refetchInterval: (query) => query.state.data?.backups.some((backup) => backup.state === "running") ? 2_000 : false,
});
