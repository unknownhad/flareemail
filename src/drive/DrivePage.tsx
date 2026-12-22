import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft, ArrowRight, Download, File as FileFallback, FilePenLine, FileSpreadsheet, FileText, HardDrive, Mail, Pencil,
  Plus, Presentation, RotateCcw, Search, Star, Trash2, Upload, X,
} from "lucide-react";
import {
  documentTypes, driveEndpoint, driveLimitLabel, extension, fileGroups, nameLimit, singleUploadLimit,
  textTypes, type DriveFile, type DriveView, type FileChange,
} from "../../shared/drive";
import { api, jsonRequest } from "../api";
import { formatBytes } from "../mailbox";
import Workspace, { type PageProps } from "../platform/Workspace";
import { attachmentCopy, downloadUrl, editable, editorUrl, hasOfficeEngine, putFile } from "./files";
import { useDriveList } from "./useDriveList";
import Compose from "../Compose";

const views = [
  { id: "all", label: "My files", icon: HardDrive },
  { id: "starred", label: "Starred", icon: Star },
  { id: "trash", label: "Trash", icon: Trash2 },
] as const;
const templates = [
  { type: "docx", label: "Document" },
  { type: "xlsx", label: "Spreadsheet" },
  { type: "pptx", label: "Presentation" },
  { type: "txt", label: "Text note" },
  { type: "md", label: "Markdown" },
];
const officeAccept = [...documentTypes, ...textTypes].map((type) => `.${type}`).join(",");
type Transfer = { controller: AbortController; name: string; size: number; uploaded: number; index: number; total: number };

function UploadProgress({ transfer }: { transfer: Transfer }) {
  const { controller, name, size, uploaded, index, total } = transfer;
  const finishing = uploaded === size;
  return <div className="workspace-panel drive-transfer">
    <div>
      <strong title={name}>{name}</strong>
      <span role="status">{finishing ? "Finishing upload…" : `Uploading ${index} of ${total} · ${Math.floor(100 * uploaded / size)}%`}</span>
    </div>
    <progress aria-label={`Upload progress for ${name}`} max={size} value={uploaded} />
    <small>{uploaded ? formatBytes(uploaded) : "0 B"} of {formatBytes(size)}</small>
    {!finishing && <button className="quiet-button" onClick={() => controller.abort()} aria-label="Cancel upload">Cancel</button>}
  </div>;
}

function FileIcon({ name }: { name: string }) {
  const type = extension(name);
  const Icon = fileGroups.spreadsheets.includes(type) ? FileSpreadsheet : fileGroups.presentations.includes(type) ? Presentation :
    fileGroups.documents.includes(type) ? FileText : fileGroups.notes.includes(type) ? FilePenLine : FileFallback;
  return <span className={`file-icon ${Icon === Presentation ? "warm" : Icon === FileText ? "blue" : Icon === FileSpreadsheet ? "green" : Icon === FilePenLine ? "purple" : ""}`}><Icon size={20} /></span>;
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
  const [sort, setSort] = useState("modified");
  const [kind, setKind] = useState("");
  const [attachment, setAttachment] = useState<File>();
  const { offset, setOffset, loading, loadError, files, hasMore } = useDriveList({ view, query, sort, kind, refresh });
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [transfer, setTransfer] = useState<Transfer>();
  const active = transfer?.controller;
  useEffect(() => {
    if (!active) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => { window.removeEventListener("beforeunload", warn); active.abort(); };
  }, [active]);
  const [dialog, setDialog] = useState<DriveFile>();
  const input = useRef<HTMLInputElement>(null);
  function navigate(next: DriveView) {
    setView(next); setQuery(""); setKind(""); setOffset(0); setNotice(""); setError("");
  }
  async function email(file: DriveFile) {
    if (busy) return;
    setBusy(true); setError(""); setNotice("");
    try {
      setAttachment(await attachmentCopy(file, session.maxAttachmentBytes));
    } catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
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
    let cancelled = false;
    let downloadOnly = false;
    try {
      for (const item of items) {
        if (office && ![...documentTypes, ...textTypes].includes(extension(item.name))) {
          throw new Error("Use Drive for files outside the supported Office formats.");
        }
        const current = { controller: new AbortController(), name: item.name, size: item.size, index: count + 1, total: items.length };
        if (item.size > singleUploadLimit) {
          setNotice("");
          setTransfer({ ...current, uploaded: 0 });
        } else setNotice(`Uploading ${count + 1} of ${items.length}…`);
        const stored = await putFile(crypto.randomUUID(), item.name, 0, item, {
          signal: current.controller.signal, onProgress: (uploaded) => setTransfer({ ...current, uploaded }),
        });
        setTransfer(undefined);
        count++;
        if (office && !editable(stored)) downloadOnly = true;
        if (office && items.length === 1 && editable(stored)) window.location.assign(editorUrl(stored));
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") cancelled = true;
      else setError(`${items[count].name}: ${(err as Error).message} Upload stopped.`);
    }
    finally {
      setTransfer(undefined);
      setBusy(false);
      if (count) {
        if (!office) setView("all");
        setQuery(""); setKind(""); setSort("modified"); setOffset(0); onRefresh();
      }
      setNotice([
        cancelled && "Upload cancelled.",
        count && `${count} ${count === 1 ? "file" : "files"} uploaded to Drive.`,
        downloadOnly && "Files above the editing limit are available to download.",
      ].filter(Boolean).join(" "));
    }
  }
  const pick = () => input.current?.click();
  const primary = office
    ? { icon: Plus, label: "New document", run: () => window.location.assign("/office/edit?new=docx") }
    : { icon: Upload, label: "Upload files", run: pick, disabled: busy };
  const heading = office ? "My documents" : views.find((item) => item.id === view)!.label;
  return <Workspace service={office ? "office" : "drive"} session={session} sessionError={sessionError}
    primary={primary} onRefresh={onRefresh} refreshing={loading}
    sidebar={(close) => <>
      <nav aria-label={office ? "Document actions" : "Drive views"}>
        {office ? <>
          <button className="nav-item" disabled={busy} onClick={() => { close(); pick(); }}><Upload size={17} />Upload & open</button>
          <a className="nav-item" href="/drive"><HardDrive size={17} />My files</a>
        </> : <>
          {views.map((item) => <button className={`nav-item ${view === item.id ? "active" : ""}`} key={item.id}
            aria-pressed={view === item.id} onClick={() => { navigate(item.id); close(); }}>
            <item.icon size={17} />{item.label}
          </button>)}
          <a className="nav-item" href="/office"><FilePenLine size={17} />Office documents</a>
        </>}
      </nav>
      {office && hasOfficeEngine && <details className="classic-options">
        <summary>Desktop LibreOffice</summary>
        <p>For OpenDocument files. Requires 1 GiB RAM and an 81 MiB download.</p>
        {["odt", "ods", "odp"].map((ext, index) => <a key={ext} href={`/office/edit?new=${ext}&desktop=1`}>New {["Writer", "Calc", "Impress"][index]} file .{ext}</a>)}
      </details>}
      <p className="sidebar-note">Private files · {driveLimitLabel} each<br />Stored in Cloudflare R2
        {office && <><br /><a href="/office-notices.txt" target="_blank" rel="noopener noreferrer">Office licenses ↗</a></>}
      </p>
    </>}>
    <div className="service-body" onDragOver={(e) => e.preventDefault()} onDrop={(e) => {
      e.preventDefault(); void upload(Array.from(e.dataTransfer.files));
    }}>
      <input type="file" multiple hidden accept={office ? officeAccept : undefined} aria-label="Choose files" ref={input} onChange={(e) => {
        void upload(Array.from(e.target.files ?? [])); e.target.value = "";
      }} />
      {office && <>
        <div className="files-heading"><h2>Create a file</h2>
          <button className="secondary-button" disabled={busy} onClick={pick}><Upload size={16} />Upload & open</button>
        </div>
        <div className="templates">
          {templates.map((item) =>
            <a key={item.type} href={`/office/edit?new=${item.type}`} className={`template workspace-panel create-${item.type}`}>
              <span className="template-preview" aria-hidden><i /><i /><i /><i /></span>
              <span className="template-label"><FileIcon name={`file.${item.type}`} /><strong>{item.label}</strong><small>.{item.type}</small></span>
            </a>)}
        </div>
        <p className="service-note">Edit trusted documents up to 16 MiB or text files up to 1 MiB. Larger files are saved to Drive for download.</p>
      </>}
      <div className="files-heading">
        <h2>{heading}</h2>
        <div className="file-filters">
          <select aria-label="Filter by file type" value={kind} onChange={(e) => { setKind(e.target.value); setOffset(0); }}>
            <option value="">All types</option>
            {Object.keys(fileGroups).map((group) => <option key={group} value={group}>{group[0].toUpperCase() + group.slice(1)}</option>)}
          </select>
          <select aria-label="Sort files" value={sort} onChange={(e) => { setSort(e.target.value); setOffset(0); }}>
            <option value="modified">Last modified</option><option value="name">Name A–Z</option><option value="size">Largest first</option>
          </select>
        </div>
        <div className="search-box">
          <Search size={16} />
          <input aria-label="Search files" value={query} maxLength={nameLimit} placeholder="Search files" onChange={(e) => { setQuery(e.target.value); setOffset(0); }} />
          {query && <button className="icon-button" aria-label="Clear search" onClick={() => { setQuery(""); setOffset(0); }}><X size={16} /></button>}
        </div>
      </div>
      {!office && <p className="service-note">{view === "trash" ? "Files stay here until you restore or permanently delete them." : `Drop files here or choose Upload files. Up to ${driveLimitLabel} per file.`}</p>}
      {(error || loadError) && <div role="alert" className="error-banner">{error || loadError}
        <button className="quiet-button" onClick={() => { setError(""); onRefresh(); }}>Refresh</button></div>}
      {notice && <p className="file-status" role="status">{notice}</p>}
      {transfer && <UploadProgress transfer={transfer} />}
      <section className="workspace-panel file-list" aria-label="Files" aria-busy={busy || loading}>
        {!files.length && !loadError && <div className="calendar-empty">
          <HardDrive size={30} />
          <p>{loading ? "Loading files…" : query || kind ? "No matching files." : view === "trash" ? "Trash is empty." :
            view === "starred" ? "Star a file to find it here." : office ? "Documents saved to Drive will appear here." : "Your Drive is empty."}</p>
          {!loading && !query && !kind && view === "all" && <button className="secondary-button" onClick={pick} disabled={busy}>Choose files</button>}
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
                <button disabled={busy || file.size > session.maxAttachmentBytes} className="icon-button" aria-label={`Email ${file.name}`}
                  title={file.size > session.maxAttachmentBytes ? "Exceeds the 10 MiB email attachment limit" : "Email a copy"} onClick={() => void email(file)}><Mail size={16} /></button>
                <button disabled={busy} className="icon-button" aria-label={`Rename ${file.name}`} title="Rename" onClick={() => setDialog(file)}><Pencil size={15} /></button>
                <button disabled={busy} className="icon-button" aria-label={`Move ${file.name} to Trash`} title="Move to Trash" onClick={() => changeFile({ trashed: true })}><Trash2 size={16} /></button>
              </>}
            </div>
          </div>;
        })}
        {(offset > 0 || hasMore) && <div className="file-pages">
          <button className="icon-button" aria-label="Previous files" disabled={!offset || loading} onClick={() => setOffset(offset - 50)}><ArrowLeft size={16} /></button>
          {offset + 1}–{offset + files.length}
          <button className="icon-button" aria-label="Next files" disabled={!hasMore || loading} onClick={() => setOffset(offset + 50)}><ArrowRight size={16} /></button>
        </div>}
      </section>
    </div>
    {dialog && <FileDialog file={dialog} onClose={() => setDialog(undefined)} onChange={(changes) => change(dialog, changes)} />}
    {attachment && <Compose session={session} initialAttachment={attachment} onClose={() => setAttachment(undefined)}
      onSent={(value) => { setAttachment(undefined); setNotice(value); }} />}
  </Workspace>;
}
