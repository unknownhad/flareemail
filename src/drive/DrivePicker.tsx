import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Paperclip, X } from "lucide-react";
import type { DriveFile } from "../../shared/drive";
import { formatBytes } from "../mailbox";
import { attachmentCopy } from "./files";
import { useDriveList } from "./useDriveList";

export default function DrivePicker({ remaining, onPick, onClose }: {
  remaining: number; onPick(file: File): void; onClose(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<AbortController | undefined>(undefined);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const { offset, setOffset, loading, loadError, files, hasMore } = useDriveList({ query });
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    element.querySelector("input")?.focus();
    return () => { pending.current?.abort(); element.close(); };
  }, []);
  async function attach(file: DriveFile) {
    if (busy) return;
    setError("");
    setBusy(true);
    const controller = new AbortController();
    pending.current = controller;
    try {
      const copy = await attachmentCopy(file, remaining, AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]));
      if (!controller.signal.aborted) onPick(copy);
    } catch (err) {
      if (!controller.signal.aborted) { setError((err as Error).message); setBusy(false); }
    }
  }
  return <dialog ref={dialog} aria-label="Attach from Drive" className="drive-picker" onCancel={onClose}>
    <header>
      <strong>Attach from Drive</strong>
      <button type="button" className="icon-button" aria-label="Close Drive picker" onClick={onClose}><X size={18} /></button>
    </header>
    <p>Your recipient gets a copy. Your Drive stays private.</p>
    <input role="searchbox" inputMode="search" className="suite-input" disabled={busy} aria-label="Search Drive" placeholder="Search Drive"
      maxLength={160} value={query} onChange={(e) => { setQuery(e.target.value); setOffset(0); setError(""); }} />
    {(loadError || error) && <p role="alert">{loadError || error}</p>}
    {busy || loading ? <p role="status">{busy ? "Attaching…" : "Loading…"}</p> :
      !files.length && !loadError && <p>No files found.</p>}
    <div className="picker-files">
      {files.map((file) => <button key={file.id} type="button" disabled={busy} onClick={() => void attach(file)}>
        <Paperclip size={16} /><span>{file.name}</span><small>{file.size ? formatBytes(file.size) : "0 B"}</small>
      </button>)}
    </div>
    {(offset > 0 || hasMore) && <div className="file-pages">
      <button type="button" className="icon-button" disabled={!offset || busy || loading} aria-label="Previous files" onClick={() => setOffset(offset - 50)}><ArrowLeft size={16} /></button>
      {offset + 1}–{offset + files.length}
      <button type="button" className="icon-button" disabled={!hasMore || busy || loading} aria-label="Next files" onClick={() => setOffset(offset + 50)}><ArrowRight size={16} /></button>
    </div>}
  </dialog>;
}
