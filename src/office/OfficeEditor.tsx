import { Component, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import type { EditorCommands } from "./WebEditor";
import { ArrowLeft, CloudCheck, Copy, Download, FileWarning, LoaderCircle, Maximize2, Minimize2, Save } from "lucide-react";
import { desktopTypes, driveEndpoint, extension, fileId, nameLimit, officeLimit, textLimit, textTypes, validName, type DriveFile } from "../../shared/drive";
import type { PageProps } from "../platform/Workspace";
import ServiceNavigation from "../components/ServiceNavigation";
import ThemeControl from "../components/ThemeControl";
import { api } from "../api";
import { downloadUrl, editable, editorUrl, hasOfficeEngine, putFile, readFile } from "../drive/files";
import type { Engine } from "./engine";
import { blankFile, checkPackage, outputType, webTypes } from "./formats";
import "./editor.css";

const WebEditor = lazy(() => import("./WebEditor"));
const initialNames: Record<string, string> = {
  txt: "Untitled note", md: "Untitled note", docx: "Untitled document", xlsx: "Untitled spreadsheet", pptx: "Untitled presentation",
  odt: "Untitled document", ods: "Untitled spreadsheet", odp: "Untitled presentation",
};
type SaveMode = "save" | "copy" | "download";
const toolbarInput = ".web-office .de-size-input, .web-office .de-tab-input";
const draftInput = `${toolbarInput}, .web-office .de-fx-input, .web-office .de-cell-edit`;

// A pointer click on a command should leave typing and undo at the caret.
// Allow fields that commit on blur (e.g. a sheet's formula bar) to do so.
function keepCaret(event: MouseEvent<HTMLElement>) {
  if (event.button === 0 && event.target instanceof Element &&
      event.target.closest(".edit-actions button, .autosave, .web-office .de-zoom, .web-office .de-cm-toggle, .web-office .de-cm-bar button") &&
      document.activeElement?.matches(".editor-sheet > textarea, .web-office [contenteditable=true], .web-office .de-cell-sink, .web-office .de-main .de-scroll")) {
    event.preventDefault();
  }
}

class EditorBoundary extends Component<{ children: ReactNode; onFailed(message: string): void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.onFailed("The editor stopped. You can reopen the last saved version or download it."); }
  render() { return this.state.failed ? null : this.props.children; }
}

export default function OfficeEditor({ sessionError }: PageProps) {
  const [params] = useState(() => new URLSearchParams(window.location.search));
  const desktop = params.get("desktop") === "1";
  const [file, setFile] = useState<DriveFile>();
  const [source, setSource] = useState<File>();
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [status, setStatus] = useState("Opening file…");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const [error, setError] = useState("");
  const [focused, setFocused] = useState(false);
  const [edited, setEdited] = useState(false);
  const [pendingInput, setPendingInput] = useState(false);
  const [downloadOnly, setDownloadOnly] = useState(false);
  const [renamed, setRenamed] = useState(false);
  const [auto, setAuto] = useState(!desktop && !params.has("id") && params.has("new"));
  const lastInput = useRef(0);
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<Engine>(undefined);
  const commands = useRef<EditorCommands | null>(null);
  const saving = useRef(false);
  const mode = useRef<SaveMode>("save");
  const revision = useRef(0);
  const ext = file ? extension(file.name) : "";
  const plain = ext === "txt" || (ext === "md" && !params.has("visual")) || (ext === "csv" && params.has("source"));
  const suffix = desktop || plain ? ext : outputType(ext);
  const conversion = ext !== suffix;
  const dirty = edited || renamed || downloadOnly || pendingInput;
  const locked = busy || !ready || !!failed;
  const loaded = useCallback(() => {
    setReady(true);
    setStatus(params.has("id") ? "Saved to Drive" : "New file");
  }, [params]);
  const fail = useCallback((message: string) => {
    setReady(false);
    setFailed(message);
    setStatus("File unavailable");
  }, []);
  function rename(value: string) {
    revision.current++;
    setName(value);
    setRenamed(true);
  }
  // The worker only reports a change once the field commits. Until then
  // protect the draft even if an earlier save finishes in the meantime.
  function checkInput() {
    if (!document.activeElement?.matches(draftInput)) setPendingInput(false);
  }

  useEffect(() => {
    document.title = "Flare Office · Editor";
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
      signal.throwIfAborted();
      setFile(item);
      const ext = extension(item.name);
      setName(item.name.slice(0, -ext.length - 1));
      if (item.size > officeLimit) throw new Error("Office can edit documents up to 16 MiB. Download the original to open it locally.");
      if (!editable(item)) throw new Error("Unsupported format or size. Text files must be UTF-8 and at most 1 MiB.");
      const bytes = id ? await readFile(item, signal) : undefined;
      signal.throwIfAborted();
      if (bytes) checkPackage(bytes, ext);
      if (desktop) {
        if (!hasOfficeEngine || !desktopTypes.includes(ext)) throw new Error("Desktop LibreOffice is unavailable for this file.");
        const { openEngine } = await import("./engine");
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        signal.throwIfAborted();
        engine.current = await openEngine(canvas.current!, ext, bytes, signal, setStatus, fail);
      } else if (textTypes.includes(ext) && !(ext === "md" && params.has("visual")) && !(ext === "csv" && !params.has("source"))) {
        if (bytes) {
          let value;
          try { value = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
          catch { throw new Error("Only UTF-8 text can be edited here."); }
          if (value.includes("\0")) throw new Error("This file contains binary data.");
          setText(value);
        }
      } else {
        const format = outputType(ext);
        const filename = bytes ? item.name : `${initialNames[type]}.${format}`;
        setSource(new File([bytes ?? blankFile(format)], filename));
        return;
      }
      if (!signal.aborted) loaded();
    }
    const timer = window.setTimeout(() => {
      controller.abort();
      fail("Opening took too long. Check your connection or try a smaller file.");
    }, desktop ? 90000 : 30000);
    load().catch((err) => { if (!signal.aborted) fail(err.message || "File unavailable."); })
      .finally(() => window.clearTimeout(timer));
    return () => { clearTimeout(timer); controller.abort(); };
  }, [params, desktop, loaded, fail]);

  useEffect(() => {
    if (!source || failed || ready) return;
    const timer = window.setTimeout(() => fail("The editor couldn’t finish opening this file. Try a smaller file or download the original."), 30000);
    return () => clearTimeout(timer);
  }, [source, failed, ready, fail]);
  useEffect(() => { if (ready && desktop) canvas.current?.focus(); }, [ready, desktop]);
  useLayoutEffect(() => {
    if (!dirty && !busy) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, busy]);

  // A converted file always gets a new ID. Only the new copy is edited on
  // subsequent saves. Keep the mounted viewer and its undo history intact.
  async function persist(blob: Blob, suggested?: string) {
    if (!file || !ready || failed || saving.current) throw new Error("Wait for the file to finish opening or saving.");
    const action = mode.current;
    checkInput();
    const title = `${name.trim()}${action === "copy" ? " (copy)" : ""}.${suffix}`;
    saving.current = true;
    const before = revision.current;
    setBusy(true);
    setError("");
    try {
      if (!name.trim() || !validName(title)) throw new Error("Enter a shorter file name without slashes.");
      if (suggested && extension(suggested) !== suffix) throw new Error("The exported format didn’t match the file. Save was cancelled.");
      if (action !== "download" && blob.size > officeLimit) throw new Error("This file exceeds the 16 MiB editing limit. Download a copy to keep your work.");
      if (webTypes.includes(suffix) || desktop) checkPackage(await blob.arrayBuffer(), suffix);
      if (action === "download") {
        const link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = title;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
        return;
      }
      if (textTypes.includes(suffix) && blob.size > textLimit) throw new Error("Text files can be up to 1 MiB. Download a copy to keep your work.");
      const copy = conversion || action === "copy";
      const saved = await putFile(copy ? crypto.randomUUID() : file.id, title, copy ? 0 : file.version, blob);
      setFile(saved);
      setDownloadOnly(false);
      if (revision.current === before) {
        setName(saved.name.slice(0, -suffix.length - 1));
        setRenamed(false);
        if (!source) setEdited(false);
      }
      const option = desktop ? "&desktop=1" : plain && suffix === "csv" ? "&source=1" : !plain && suffix === "md" ? "&visual=1" : "";
      history.replaceState(null, "", editorUrl(saved) + option);
      setStatus(copy ? "Editing the saved copy" : "Saved to Drive");
    } catch (err) {
      setError((err as Error).message);
      setAuto(false);
      throw err;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  async function save(action: SaveMode) {
    if (locked || saving.current || commands.current?.snapshot().saving) return;
    mode.current = action;
    setBusy(true);
    setError("");
    try {
      if (source) {
        if (!commands.current) throw new Error("The document is still opening.");
        // Ctrl+S doesn't move focus like a click. Commit the typed size or
        // sheet name before the controller asks the worker for the file.
        const field = document.activeElement;
        if (field instanceof HTMLInputElement && field.matches(toolbarInput)) field.blur();
        // This flushes pending cell, text and slide edits before serializing.
        await commands.current.save();
      } else await persist(plain ? new Blob([text]) : await engine.current!.exportFile());
    } catch (err) { setError((err as Error).message); setAuto(false); }
    finally { mode.current = "save"; setBusy(false); }
  }
  // Bind the new revision and lock state in the same commit that enables
  // the Save button. A key pressed before paint must not use the old lock.
  useLayoutEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        event.stopImmediatePropagation();
        void save("save");
      }
    }
    window.addEventListener("keydown", shortcut, true);
    return () => window.removeEventListener("keydown", shortcut, true);
  });
  useEffect(() => {
    if (!dirty || pendingInput || !auto || locked || error || sessionError || !name.trim() || conversion) return;
    function whenIdle() {
      const remaining = 3000 - (performance.now() - lastInput.current);
      if (remaining > 0) timer = window.setTimeout(whenIdle, remaining);
      else void save("save");
    }
    let timer = window.setTimeout(whenIdle, 3000);
    return () => window.clearTimeout(timer);
  }, [dirty, pendingInput, auto, locked, error, sessionError, name, text, conversion, file]);

  const classic = hasOfficeEngine && desktopTypes.includes(ext);
  const classicLink = file?.version ? `${editorUrl(file)}&desktop=1` : `/office/edit?new=${ext}&desktop=1`;
  const webLink = file?.version ? editorUrl(file) : `/office/edit?new=${outputType(ext)}`;
  const loading = <div className="engine-loading"><LoaderCircle className="spin" size={23} />{status}</div>;
  return <div className={`office-editor${focused ? " focus-mode" : ""}`}>
    {!focused && <ServiceNavigation current="office" />}
    <main className="editing-area" onMouseDownCapture={keepCaret}>
      <header className="office-header">
        <a className="icon-button" href="/office" aria-label="All documents" title="Back to Office"><ArrowLeft size={20} /></a>
        <label className="editor-name">
          <input aria-label="File name" disabled={locked} value={name} maxLength={nameLimit - 1 - suffix.length}
            onChange={(e) => rename(e.target.value)} />
          {suffix && <span>.{suffix}</span>}
        </label>
        <span role="status" className="edit-status">{!locked && !dirty && !!file?.version && !conversion && <CloudCheck size={16} />}
          {busy ? "Saving…" : failed ? "File unavailable" : dirty ? "Unsaved changes" : conversion && ready ? "Editing a copy" : status}
        </span>
        {!desktop && !conversion && <label className="autosave"><input type="checkbox" disabled={locked} checked={auto}
          onChange={(event) => setAuto(event.target.checked)} />Autosave</label>}
        <div className="edit-actions">
          <button className="icon-button" aria-label="Save a copy" title="Save a copy" disabled={locked} onClick={() => void save("copy")}><Copy size={17} /></button>
          <button className="icon-button" aria-label="Download" title="Download edits" disabled={locked} onClick={() => void save("download")}><Download size={17} /></button>
          <button className="icon-button" aria-label="Focus mode" aria-pressed={focused} title="Focus mode" onClick={() => setFocused(!focused)}>
            {focused ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
          </button>
          <ThemeControl />
          <button className="primary-button" aria-label="Save to Drive" disabled={locked} onClick={() => void save("save")}>
            <Save size={16} />{conversion ? "Save copy" : "Save"}
          </button>
        </div>
      </header>
      {(error || sessionError) && !failed && <div className="error-banner" role="alert">{error || sessionError}
        <button className="quiet-button" disabled={locked} onClick={() => void save("copy")}>Save as copy</button>
      </div>}
      {file && !failed && (desktop || conversion || ext === "md" || ext === "csv") && <div className="format-note">
        {desktop ? <>Desktop LibreOffice · Use Save or Ctrl+S to save to Drive. <a href={webLink}>Switch to web editor</a></> :
          conversion ? <>Saving creates a .{suffix} copy. The .{ext} original stays unchanged.
            {classic && <a href={classicLink}>Keep .{ext} in LibreOffice (1 GiB RAM)</a>}</> : null}
        {!!file.version && (ext === "md" || ext === "csv") && <a href={editorUrl(file) + (plain ? "&visual=1" : "&source=1")}>
          {plain ? ext === "csv" ? "Open as spreadsheet" : "Visual editor" : "Edit source"}</a>}
      </div>}
      <section className="editor-sheet" aria-label="Editor" onInputCapture={() => { lastInput.current = performance.now(); }}
        onFocus={(event) => {
          // A toolbar function inserts a formula starter without an input event.
          const field = event.target;
          if (field instanceof HTMLTextAreaElement && field.matches(".web-office .de-cell-edit") &&
              field.value.startsWith("=") && field.value.endsWith("(")) setPendingInput(true);
        }}
        onChange={(event) => {
          // Let the engine consume the keystroke before rerendering its controlled input.
          if (event.target instanceof Element && event.target.matches(`${draftInput}, .web-office .de-cell-sink`)) setPendingInput(true);
        }}
        onBlurCapture={() => { if (pendingInput) requestAnimationFrame(checkInput); }}
        onKeyUpCapture={pendingInput ? checkInput : undefined}
        onKeyDownCapture={() => { lastInput.current = performance.now(); }}>
        {failed ? <div className="editor-recovery">
          <FileWarning size={32} /><h2>Couldn’t open this file</h2>
          <p role="alert">{failed}</p>
          <div>
            <button className="primary-button" onClick={() => window.location.reload()}>Try again</button>
            {!!file?.version && <a className="secondary-button" href={downloadUrl(file)} download={file.name}>Download original</a>}
            {desktop && <a className="secondary-button" href={webLink}>Use web editor</a>}
            {file?.version && !plain && textTypes.includes(ext) ? <a className="secondary-button" href={`${editorUrl(file)}&source=1`}>Edit source</a> : null}
            <a className="quiet-button" href="/office">Back to Office</a>
          </div>
        </div> : <>
          {!source && !ready && loading}
          {plain && ready && <textarea autoFocus aria-label="Document text" placeholder="Start writing…" value={text}
            onChange={(e) => { revision.current++; setText(e.target.value); setEdited(true); }} />}
          {source && <EditorBoundary onFailed={fail}><Suspense fallback={loading}>
            <WebEditor source={source} commands={commands} onReady={loaded} onFailed={fail} onRename={rename} onSave={persist}
              onDirty={(value) => {
                // The viewer counts its export as a save. Downloading a file
                // must leave autosave and the unsaved-edit warning active.
                if (!value && mode.current === "download") setDownloadOnly(true);
                setEdited(value);
              }}
              onError={(value) => { setAuto(false); setError((previous) => previous || value); }} />
          </Suspense></EditorBoundary>}
          {desktop && <canvas id="qtcanvas" aria-label="Office document" ref={canvas} contentEditable tabIndex={0}
            style={{ visibility: ready ? "visible" : "hidden" }} inert={busy}
            onPointerDownCapture={() => setEdited(true)} onKeyDownCapture={() => setEdited(true)} onPasteCapture={() => setEdited(true)}
            onContextMenu={(e) => e.preventDefault()} />}
        </>}
      </section>
      {plain && ready && <footer className="note-count">{text.match(/\S+/g)?.length ?? 0} words · {text.length} characters</footer>}
    </main>
  </div>;
}
