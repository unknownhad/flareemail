import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft, ArrowRight, Download, File, FilePenLine, FileSpreadsheet, FileText, HardDrive, Pencil,
  Presentation, RotateCcw, Search, Star, Trash2, Upload, X,
} from "lucide-react";
import { driveEndpoint, extension, nameLimit, type DriveFile, type DrivePage as Listing, type DriveView, type FileChange } from "../../shared/drive";
import { api, jsonRequest } from "../api";
import { formatBytes } from "../mailbox";
import Workspace, { type PageProps } from "../platform/Workspace";
import { downloadUrl, editable, editorUrl, hasOfficeEngine, putFile } from "./files";

const views = [
  { id: "all", label: "My files", icon: HardDrive },
  { id: "starred", label: "Starred", icon: Star },
  { id: "trash", label: "Trash", icon: Trash2 },
] as const;
const templates = [
  { type: "odt", label: "Document" },
  { type: "ods", label: "Spreadsheet" },
  { type: "odp", label: "Presentation" },
  { type: "txt", label: "Text note" },
];

function FileIcon({ name }: { name: string }) {
  const type = extension(name);
  const Icon = ["ods", "xlsx", "csv"].includes(type) ? FileSpreadsheet : ["odp", "pptx"].includes(type) ? Presentation :
    ["odt", "docx", "txt", "md"].includes(type) ? FileText : File;
  return <span className={`file-icon ${Icon === Presentation ? "warm" : Icon === FileText ? "blue" : ""}`}><Icon size={20} /></span>;
}

function FileDialog({ file, onClose, onChange }: {
  file: DriveFile; onClose(): void; onChange(change?: FileChange): Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(file.name);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    node.querySelector("input")?.select();
    return () => node.close();
  }, []);
  return <dialog className="event-editor" aria-labelledby="file-heading" ref={dialog}
    onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={async (e) => {
      e.preventDefault();
      if (busy) return;
      setBusy(true);
      try { await onChange(file.trashed ? undefined : { name: name.trim() }); onClose(); }
      catch (err) { setError((err as Error).message); setBusy(false); }
    }}>
      <fieldset disabled={busy}>
        <h2 id="file-heading">{file.trashed ? "Delete permanently?" : "Rename file"}</h2>
        {file.trashed ? <p>This permanently removes “{file.name}” from Drive.</p> :
          <label>File name<input required maxLength={nameLimit} value={name} onChange={(e) => setName(e.target.value)} /></label>}
        {error && <div className="inline-error" role="alert">{error}</div>}
        <div className="event-actions">
          <button type="button" className="secondary-button" onClick={onClose}>Cancel</button>
          <button type="submit" className={`primary-button ${file.trashed ? "confirm-delete" : ""}`}>{file.trashed ? "Delete forever" : "Rename"}</button>
        </div>
      </fieldset>
    </form>
  </dialog>;
}

export default function DrivePage({ session, sessionError, refresh, onRefresh, office = false }: PageProps & { office?: boolean }) {
  const [view, setView] = useState<DriveView>(office ? "office" : "all");
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [result, setResult] = useState<Listing & { params: string }>();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<DriveFile>();
  const input = useRef<HTMLInputElement>(null);
  const params = new URLSearchParams({ view, q: query.trim(), offset: String(offset) }).toString();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setLoadError("");
    const timer = window.setTimeout(() => {
      api<Listing>(`${driveEndpoint}?${params}`, { signal }).then((data) => {
        if (signal.aborted) return;
        if (!Array.isArray(data.files)) throw new Error("File list unavailable.");
        if (offset && !data.files.length) setOffset(offset - 50);
        else setResult({ params, ...data });
      }).catch((err) => { if (!signal.aborted) setLoadError(err.message); })
        .finally(() => { if (!signal.aborted) setLoading(false); });
    }, query ? 220 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [params, refresh, offset, query]);

  const files = result?.params === params ? result.files : [];
  function navigate(next: DriveView) {
    setView(next); setQuery(""); setOffset(0); setNotice(""); setError("");
  }
  async function change(file: DriveFile, changes?: FileChange) {
    setBusy(true); setError(""); setNotice("");
    try {
      await api(`${driveEndpoint}/${file.id}`, jsonRequest(changes ? "PATCH" : "DELETE", { version: file.version, ...changes }));
      onRefresh();
      setNotice(!changes ? "File deleted." : "trashed" in changes ? changes.trashed ? "Moved to Trash." : "Restored to My files." : "File updated.");
    } finally { setBusy(false); }
  }
  async function upload(items: File[]) {
    if (busy || !items.length) return;
    setBusy(true); setError(""); setNotice("");
    let count = 0;
    try {
      for (const item of items) {
        setNotice(`Uploading ${count + 1} of ${items.length}…`);
        await putFile(crypto.randomUUID(), item.name, 0, item);
        count++;
      }
    } catch (err) { setError(`${items[count].name}: ${(err as Error).message} Upload stopped.`); }
    finally {
      setBusy(false);
      if (count) {
        if (!office) setView("all");
        setQuery(""); setOffset(0); onRefresh();
      }
      setNotice(count ? `${count} ${count === 1 ? "file" : "files"} uploaded to Drive.` : "");
    }
  }
  const pick = () => input.current?.click();
  const primary = office
    ? { icon: FilePenLine, label: "New note", run: () => window.location.assign("/office/edit?new=txt") }
    : { icon: Upload, label: "Upload files", run: pick, disabled: busy };
  const heading = office ? "My documents" : views.find((item) => item.id === view)!.label;
  return <Workspace service={office ? "office" : "drive"} session={session} sessionError={sessionError}
    primary={primary} onRefresh={onRefresh} refreshing={loading}
    sidebar={(close) => <>
      <nav aria-label={office ? "Document actions" : "Drive views"}>
        {office ? <>
          <button className="nav-item" disabled={busy} onClick={() => { close(); pick(); }}><Upload size={17} />Upload files</button>
          <a className="nav-item" href="/drive"><HardDrive size={17} />My files</a>
        </> : <>
          {views.map((item) => <button className={`nav-item ${view === item.id ? "active" : ""}`} key={item.id}
            aria-pressed={view === item.id} onClick={() => { navigate(item.id); close(); }}>
            <item.icon size={17} />{item.label}
          </button>)}
          <a className="nav-item" href="/office"><FilePenLine size={17} />Office documents</a>
        </>}
      </nav>
      <p className="sidebar-note">Private files · 16 MiB each<br />Stored in Cloudflare R2
        {office && hasOfficeEngine && <><br /><a href="/office-notices.txt" target="_blank" rel="noopener noreferrer">Office licenses ↗</a></>}
      </p>
    </>}>
    <div className="service-body" onDragOver={(e) => e.preventDefault()} onDrop={(e) => {
      e.preventDefault(); void upload(Array.from(e.dataTransfer.files));
    }}>
      <input type="file" multiple hidden aria-label="Choose files" ref={input} onChange={(e) => {
        void upload(Array.from(e.target.files ?? [])); e.target.value = "";
      }} />
      {office && <>
        <h2>Create a file</h2>
        <div className="templates">
          {templates.filter((item) => item.type === "txt" || hasOfficeEngine).map((item) =>
            <a key={item.type} href={`/office/edit?new=${item.type}`} className="template workspace-panel">
              <FileIcon name={`file.${item.type}`} /><strong>{item.label}</strong><small>.{item.type}</small>
            </a>)}
          <button className="template workspace-panel" disabled={busy} onClick={pick}><Upload size={19} />Upload</button>
        </div>
        <p className="service-note">{hasOfficeEngine
          ? "Writer, Calc and Impress run in your browser. Allow about 81 MiB to load the editor. Use a desktop and open only trusted files."
          : "This installation supports UTF-8 text, Markdown and CSV. Prepare the optional LibreOffice engine to enable documents, spreadsheets and presentations."}</p>
      </>}
      <div className="files-heading">
        <h2>{heading}</h2>
        <div className="search-box">
          <Search size={16} />
          <input aria-label="Search files" value={query} maxLength={nameLimit} placeholder="Search files" onChange={(e) => { setQuery(e.target.value); setOffset(0); }} />
          {query && <button className="icon-button" aria-label="Clear search" onClick={() => { setQuery(""); setOffset(0); }}><X size={16} /></button>}
        </div>
      </div>
      {!office && <p className="service-note">{view === "trash" ? "Files stay here until you restore or permanently delete them." : "Drop files here or choose Upload files. Up to 16 MiB per file."}</p>}
      {(error || loadError) && <div role="alert" className="error-banner">{error || loadError}
        <button className="quiet-button" onClick={() => { setError(""); onRefresh(); }}>Refresh</button></div>}
      {notice && <p className="file-status" role="status">{notice}</p>}
      <section className="workspace-panel file-list" aria-label="Files" aria-busy={busy || loading}>
        {!files.length && !loadError && <div className="calendar-empty">
          <HardDrive size={30} />
          <p>{loading ? "Loading files…" : query ? "No matching files." : view === "trash" ? "Trash is empty." :
            view === "starred" ? "Star a file to find it here." : office ? "Documents saved to Drive will appear here." : "Your Drive is empty."}</p>
          {!loading && !query && view === "all" && <button className="secondary-button" onClick={pick} disabled={busy}>Choose files</button>}
        </div>}
        {!!files.length && <div className="file-row file-caption" aria-hidden="true"><span>Name</span><span>Modified</span><span>Size</span><span /></div>}
        {files.map((file) => {
          const open = editable(file);
          const date = new Date(file.modified);
          const changeFile = (update: FileChange) => void change(file, update).catch((err) => setError(err.message));
          const label = <><FileIcon name={file.name} /><span>{file.name}</span></>;
          return <div className="file-row" key={file.id}>
            {file.trashed ? <span className="file-name">{label}</span> :
              <a className="file-name" href={open ? editorUrl(file) : downloadUrl(file)} download={open ? undefined : file.name}
                title={open ? "Open in Office" : "Download file"}>{label}</a>}
            <time title={date.toLocaleString()}>{date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}</time>
            <span>{file.size ? formatBytes(file.size) : "0 B"}</span>
            <div className="file-actions">
              {file.trashed ? <>
                <button disabled={busy} className="icon-button" aria-label={`Restore ${file.name}`} title="Restore" onClick={() => changeFile({ trashed: false })}><RotateCcw size={16} /></button>
                <button disabled={busy} className="icon-button" aria-label={`Delete ${file.name} forever`} title="Delete forever" onClick={() => setDialog(file)}><Trash2 size={16} /></button>
              </> : <>
                <button className="icon-button" disabled={busy} aria-label={`Star ${file.name}`} title={file.starred ? "Remove star" : "Star"} aria-pressed={file.starred} onClick={() => changeFile({ starred: !file.starred })}>
                  <Star size={16} fill={file.starred ? "currentColor" : "none"} />
                </button>
                <a className="icon-button" href={downloadUrl(file)} download={file.name} aria-label={`Download ${file.name}`} title="Download"><Download size={16} /></a>
                <button disabled={busy} className="icon-button" aria-label={`Rename ${file.name}`} title="Rename" onClick={() => setDialog(file)}><Pencil size={15} /></button>
                <button disabled={busy} className="icon-button" aria-label={`Move ${file.name} to Trash`} title="Move to Trash" onClick={() => changeFile({ trashed: true })}><Trash2 size={16} /></button>
              </>}
            </div>
          </div>;
        })}
        {(offset > 0 || result?.hasMore) && <div className="file-pages">
          <button className="icon-button" aria-label="Previous files" disabled={!offset || loading} onClick={() => setOffset(offset - 50)}><ArrowLeft size={16} /></button>
          {offset + 1}–{offset + files.length}
          <button className="icon-button" aria-label="Next files" disabled={!result?.hasMore || loading} onClick={() => setOffset(offset + 50)}><ArrowRight size={16} /></button>
        </div>}
      </section>
    </div>
    {dialog && <FileDialog file={dialog} onClose={() => setDialog(undefined)} onChange={(changes) => change(dialog, changes)} />}
  </Workspace>;
}
