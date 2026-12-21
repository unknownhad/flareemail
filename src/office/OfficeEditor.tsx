import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Copy, Download, LoaderCircle, Save } from "lucide-react";
import { driveEndpoint, extension, fileId, nameLimit, textLimit, textTypes, validName, type DriveFile } from "../../shared/drive";
import Workspace, { type PageProps } from "../platform/Workspace";
import { api } from "../api";
import { editable, editorUrl, hasOfficeEngine, putFile, readFile } from "../drive/files";
import { openEngine, type Engine } from "./engine";

const initialNames: Record<string, string> = { txt: "Untitled note", odt: "Untitled document", ods: "Untitled spreadsheet", odp: "Untitled presentation" };

export default function OfficeEditor({ session, sessionError }: PageProps) {
  const [params] = useState(() => new URLSearchParams(window.location.search));
  const [file, setFile] = useState<DriveFile>();
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [status, setStatus] = useState("Loading file…");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<Engine>(undefined);
  const suffix = file && extension(file.name);
  const plain = suffix && textTypes.includes(suffix);
  const locked = busy || !ready;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const id = params.get("id");
      const type = params.get("new") ?? "";
      let item: DriveFile;
      if (id && fileId.test(id)) {
        item = (await api<{ file: DriveFile }>(`${driveEndpoint}/${id}`, { signal })).file;
      } else if (!id && Object.hasOwn(initialNames, type)) {
        item = { id: crypto.randomUUID(), name: `${initialNames[type]}.${type}`, version: 0, size: 0, modified: 0, starred: false, trashed: false };
      } else throw new Error("Choose a file in Drive or create a new document.");
      if (signal.aborted) return;
      if (!editable(item)) throw new Error("This file cannot be opened here. Text notes must be UTF-8 and at most 1 MiB.");
      setFile(item);
      const ext = extension(item.name);
      setName(item.name.slice(0, -ext.length - 1));
      const bytes = id ? await readFile(item, signal) : undefined;
      signal.throwIfAborted();
      if (textTypes.includes(ext)) {
        if (bytes) {
          let value;
          try { value = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
          catch { throw new Error("Only UTF-8 text can be edited here."); }
          if (value.includes("\0")) throw new Error("This file contains binary data.");
          setText(value);
        }
      } else {
        // Let React lay out the canvas before Qt reads its dimensions.
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        signal.throwIfAborted();
        engine.current = await openEngine(canvas.current!, ext, bytes, signal, setStatus);
      }
      if (!signal.aborted) {
        setReady(true);
        setStatus(id ? "Saved to Drive" : "New file · Save to keep it");
      }
    }
    load().catch((err) => { if (!signal.aborted) { setError(err.message); setStatus(""); } });
    return () => controller.abort();
  }, [params]);

  useEffect(() => {
    // Qt is initialized while hidden. Focus only after React shows its canvas.
    if (ready && !plain) canvas.current?.focus();
  }, [ready, plain]);

  useEffect(() => {
    if (!dirty && !busy) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, busy]);

  async function save(mode: "save" | "copy" | "download") {
    if (!file || locked) return;
    const title = `${name.trim()}${mode === "copy" ? " (copy)" : ""}.${suffix}`;
    if (!name.trim() || !validName(title)) return setError("Enter a shorter file name without slashes.");
    setBusy(true); setError("");
    try {
      const blob = plain ? new Blob([text]) : await engine.current!.exportFile();
      if (mode === "download") {
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = title;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
        return;
      }
      if (plain && blob.size > textLimit) throw new Error("Text files can be up to 1 MiB. Download a copy to keep your work.");
      const saved = await putFile(mode === "copy" ? crypto.randomUUID() : file.id, title, mode === "copy" ? 0 : file.version, blob);
      setFile(saved);
      setName(saved.name.slice(0, -extension(saved.name).length - 1));
      history.replaceState(null, "", editorUrl(saved));
      setDirty(false);
      setStatus(mode === "copy" ? "Editing the saved copy" : "Saved to Drive");
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault(); event.stopImmediatePropagation();
        void save("save");
      }
    }
    window.addEventListener("keydown", shortcut, true);
    return () => window.removeEventListener("keydown", shortcut, true);
  });
  return <Workspace service="office" session={session} sessionError={sessionError} className="office-editing"
    primary={{ label: "Save to Drive", icon: Save, run: () => void save("save"), disabled: locked }}
    sidebar={(close) => <nav aria-label="Editor actions">
      <a className="nav-item" href="/office"><ArrowLeft size={17} />All documents</a>
      <button className="nav-item" disabled={locked} onClick={() => { close(); void save("copy"); }}><Copy size={17} />Save a copy</button>
      <button className="nav-item" disabled={locked} onClick={() => { close(); void save("download"); }}><Download size={17} />Download</button>
      {!plain && file && <p className="sidebar-note">Use Save to Drive or Ctrl+S to keep changes. The editor’s File menu works only in browser memory.</p>}
    </nav>}>
    <div className="editor-toolbar">
      <label className="editor-name">
        <input aria-label="File name" disabled={locked} value={name} maxLength={nameLimit - 1 - (suffix?.length ?? 0)}
          onChange={(e) => { setName(e.target.value); setDirty(true); }} />
        {suffix && <span>.{suffix}</span>}
      </label>
      <span role="status">{busy ? "Working…" : dirty ? "Unsaved changes" : status}</span>
    </div>
    {error && <div className="error-banner" role="alert">{error}
      {ready ? <button className="quiet-button" disabled={busy} onClick={() => void save("copy")}>Save as copy</button> : <a href="/office">Back to Office</a>}
    </div>}
    <div className="workspace-panel editor-sheet">
      {!ready && !error && <div className="engine-loading"><LoaderCircle className="spin" size={26} />{status}</div>}
      {plain && ready && <textarea aria-label="Document text" readOnly={busy} placeholder="Start writing…" value={text}
        onChange={(e) => { setText(e.target.value); setDirty(true); }} />}
      {hasOfficeEngine && !plain && <canvas id="qtcanvas" aria-label="Office document" ref={canvas} contentEditable tabIndex={0}
        style={{ visibility: ready ? "visible" : "hidden" }} inert={busy}
        onPointerDownCapture={() => setDirty(true)} onKeyDownCapture={() => setDirty(true)} onPasteCapture={() => setDirty(true)}
        onContextMenu={(e) => e.preventDefault()} />}
    </div>
  </Workspace>;
}
