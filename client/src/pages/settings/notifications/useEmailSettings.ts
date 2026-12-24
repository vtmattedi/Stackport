import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../../api/client";
import type { NotificationConfig } from "../../../api/types";

const KEY = ["notifications", "email"];
export type EmailDraft = Pick<NotificationConfig, "enabled" | "provider" | "credentialId" | "fromAddress" | "toAddress">;
const pick = ({ enabled, provider, credentialId, fromAddress, toAddress }: EmailDraft): EmailDraft => ({ enabled, provider, credentialId, fromAddress, toAddress });

/** The saved email settings and the edits on top of them. */
export function useEmailSettings() {
  const cache = useQueryClient();
  const query = useQuery({ queryKey: KEY, queryFn: api.getNotificationConfig });
  const [draft, setDraft] = useState<EmailDraft | null>(null);
  const saved = query.data;
  const form = draft ?? saved;
  const changed = !!saved && !!draft && JSON.stringify(pick(draft)) !== JSON.stringify(pick(saved));
  return {
    saved, form, changed, error: query.error,
    problem: form?.enabled && (!form.fromAddress || !form.toAddress) ? "Email needs an address to send from and one to send to." : null,
    ready: !!saved?.hasApiKey && !!saved.fromAddress && !!saved.toAddress,
    edit: (next: Partial<EmailDraft>) => { if (form) setDraft({ ...pick(form), ...next }); },
    discard: () => setDraft(null),
    save: async () => {
      if (!draft) return;
      cache.setQueryData(KEY, await api.updateNotificationConfig(pick(draft)));
      setDraft(null);
    },
  };
}
