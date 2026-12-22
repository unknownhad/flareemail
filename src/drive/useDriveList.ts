import { useEffect, useState } from "react";
import { driveEndpoint, type DrivePage, type DriveView } from "../../shared/drive";
import { api } from "../api";

export function useDriveList({ view = "all", query, kind = "", sort = "modified", refresh = 0 }: {
  view?: DriveView; query: string; kind?: string; sort?: string; refresh?: number;
}) {
  const [offset, setOffset] = useState(0);
  const [result, setResult] = useState<DrivePage & { params: string }>();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const params = new URLSearchParams({ view, q: query.trim(), sort, kind, offset: String(offset) }).toString();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setLoadError("");
    const timer = window.setTimeout(() => {
      api<DrivePage>(`${driveEndpoint}?${params}`, { signal }).then((data) => {
        if (signal.aborted) return;
        if (!Array.isArray(data.files)) throw new Error("File list unavailable.");
        if (offset && !data.files.length) setOffset(offset - 50);
        else setResult({ params, ...data });
      }).catch((err) => { if (!signal.aborted) setLoadError(err.message); })
        .finally(() => { if (!signal.aborted) setLoading(false); });
    }, query ? 220 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [params, refresh, offset, query]);
  const page = result?.params === params ? result : undefined;
  return { offset, setOffset, loading, loadError, files: page?.files ?? [], hasMore: !!page?.hasMore };
}
