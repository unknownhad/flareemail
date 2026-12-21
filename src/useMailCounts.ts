import { useEffect, useState } from "react";
import { api } from "./api";

type Stats = { folders: { folder: string; total: number; unread: number }[]; drafts: number };

export function useMailCounts(domain: string, mailbox: string, refresh: number) {
  const [result, setResult] = useState<{ scope: string; counts: Record<string, number>; countError: boolean }>();
  const params = new URLSearchParams();
  if (domain) params.set("domain", domain);
  if (mailbox) params.set("mailbox", mailbox);
  const scope = params.toString();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    api<Stats>(`/api/stats?${scope}`, { signal }).then((stats) => {
      if (signal.aborted) return;
      const counts: Record<string, number> = { inbox: 0, inboxTotal: 0, drafts: stats.drafts };
      for (const entry of stats.folders) {
        if (entry.folder === "inbox") {
          counts.inbox = entry.unread;
          counts.inboxTotal = entry.total;
        } else counts[entry.folder] = entry.total;
      }
      setResult({ scope, counts, countError: false });
    }).catch(() => {
      if (!signal.aborted) setResult({ scope, counts: {}, countError: true });
    });
    return () => controller.abort();
  }, [scope, refresh]);

  return result?.scope === scope ? result : { counts: {} as Record<string, number>, countError: false };
}
