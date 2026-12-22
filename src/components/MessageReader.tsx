import { useEffect, useRef, useState } from "react";
import { Archive, ArrowLeft, CalendarPlus, Download, FileText, Forward, HardDrive, Inbox, Mail, Maximize2, Minimize2, Paperclip, Reply, ReplyAll, Shield, Trash2 } from "lucide-react";
import MessageBody from "../MessageBody";
import type { FullMessage, MailSummary } from "../types";
import { formatBytes, initials, statusLabel } from "../mailbox";
import type { DraftAction } from "../message-draft";
import { validName, type DriveFile } from "../../shared/drive";
import { editable, editorUrl, putFile } from "../drive/files";
import { workspaceHeaders } from "../api";
import { retentionMs } from "../../shared/retention";

function Attachment({ item, messageId }: { item: FullMessage["attachments"][number]; messageId: string }) {
  const [saved, setSaved] = useState<DriveFile>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const url = `/api/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(item.id)}`;
  async function save() {
    if (saving || saved) return;
    setSaving(true);
    setError("");
    try {
      if (!validName(item.filename)) throw new Error("Download this attachment and rename it before uploading to Drive.");
      const response = await fetch(url, {
        credentials: "same-origin", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(30000),
        headers: workspaceHeaders(),
      });
      if (!response.ok || !response.headers.get("Content-Type")?.startsWith("application/octet-stream")) {
        throw new Error("Attachment unavailable. Check your sign-in and try again.");
      }
      const blob = await response.blob();
      if (blob.size !== item.size) throw new Error("The attachment download was incomplete.");
      setSaved(await putFile(crypto.randomUUID(), item.filename, 0, blob));
    } catch (err) { setError((err as Error).message); }
    finally { setSaving(false); }
  }
  return <div className="attachment-actions">
    <a className="attachment" href={url}>
      <FileText size={20} /><span><strong>{item.filename}</strong><small>{formatBytes(item.size)} · Download</small></span><Download size={16} />
    </a>
    {saved ? <span role="status">Saved · <a href={editable(saved) ? editorUrl(saved) : "/drive"}>{editable(saved) ? "Open in Office" : "View Drive"}</a></span> :
      <button className="quiet-button" disabled={saving} onClick={() => void save()} aria-label={`Save ${item.filename} to Drive`}>
        <HardDrive size={16} />{saving ? "Saving…" : "Save to Drive"}
      </button>}
    {error && <span role="alert" className="inline-error">{error}</span>}
  </div>;
}

function safeUnsubscribeUrl(value: string) {
  return /^(?:https:|mailto:)/i.test(value) ? value : undefined;
}

function RetentionNotice({ message }: { message: FullMessage }) {
  const { folder, spam_reason, retention_started_at } = message;
  if (folder !== "spam" && folder !== "trash") return null;
  const expires = typeof retention_started_at === "number"
    ? new Date(retention_started_at + retentionMs[folder]) : null;
  const reason = folder === "spam" && spam_reason;
  if (!reason && !expires) return null;
  return <div className="setup-banner">
    {folder === "spam" ? <Shield size={16} /> : <Trash2 size={16} />}
    <div>
      {reason && <strong>{reason}</strong>}
      {expires && <div>Move this message out of {folder === "spam" ? "Spam" : "Trash"} before{" "}
        <time dateTime={expires.toISOString()}>{expires.toLocaleString()}</time> to keep it.</div>}
    </div>
  </div>;
}

type MessageReaderProps = {
  selected?: FullMessage;
  reading: boolean;
  expanded: boolean;
  onToggleExpanded(): void;
  onClose(): void;
  onPatch(message: MailSummary, update: Record<string, unknown>): void;
  onRespond(message: FullMessage, action: DraftAction): void;
  onCreateEvent(message: FullMessage): void;
};

export default function MessageReader({ selected, reading, expanded, onToggleExpanded, onClose, onPatch, onRespond, onCreateEvent }: MessageReaderProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (expanded) heading.current?.focus({ preventScroll: true });
  }, [expanded, selected?.id]);
  return <article className="reader" aria-label="Selected message" onKeyDown={(event) => {
    if (event.key === "Escape" && expanded) { event.preventDefault(); onToggleExpanded(); }
  }}>
    <div className="reader-toolbar">
      <button className="icon-button" aria-label="Close message" onClick={onClose}><ArrowLeft size={18} /></button>
      <span className="reader-label">MESSAGE</span>
      <button className="icon-button" aria-label={expanded ? "Return to split view" : "Expand message"} onClick={onToggleExpanded}>
        {expanded ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
      </button>
      {selected && <div className="toolbar-actions">
        {["archive", "spam"].includes(selected.folder)
          ? <button className="icon-button" title={selected.direction === "outbound" ? "Move to Sent" : "Move to Inbox"}
            onClick={() => onPatch(selected, { folder: selected.direction === "outbound" ? "sent" : "inbox" })}><Inbox size={17} /></button>
          : <button className="icon-button" title="Archive" aria-label="Archive message" onClick={() => onPatch(selected, { folder: "archive" })}><Archive size={17} /></button>}
        <button className="icon-button" aria-label="Mark as unread" onClick={() => onPatch(selected, { unread: true })}><Mail size={17} /></button>
        {selected.folder !== "spam" && <button className="icon-button" aria-label="Move to spam" onClick={() => onPatch(selected, { folder: "spam" })}><Shield size={17} /></button>}
        <button className="icon-button" aria-label={selected.folder === "trash" ? "Restore message" : "Move to trash"}
          onClick={() => onPatch(selected, { folder: selected.folder === "trash" ? (selected.direction === "outbound" ? "sent" : "inbox") : "trash" })}>
          {selected.folder === "trash" ? <Inbox size={17} /> : <Trash2 size={17} />}
        </button>
      </div>}
    </div>
    {reading && !selected ? <div className="reader-loading">Loading…</div> : selected && <div className="reader-scroll">
      <div className="reader-header">
        <div className="message-address-label">{selected.mailbox}</div>
        <h2 ref={heading} tabIndex={-1}>{selected.subject || "(No subject)"}</h2>
        <RetentionNotice message={selected} />
        <div className="sender-detail">
          <span className="avatar avatar-1">{initials(selected.from_name || selected.from_address)}</span>
          <div><strong>{selected.from_name || selected.from_address}</strong>
            <span>{selected.from_name && `${selected.from_address} · `}{new Date(selected.received_at).toLocaleString()}</span>
            <span>To: {selected.to.join(", ") || "undisclosed recipients"}</span>
            {selected.cc.length > 0 && <span>Cc: {selected.cc.join(", ")}</span>}
            {!!selected.bcc?.length && <span>Bcc: {selected.bcc.join(", ")}</span>}
          </div>
        </div>
        {selected.direction === "outbound" && <div className={`send-status ${selected.error_code ? "warning-text" : ""}`}>
          {statusLabel(selected.status)}{selected.error_code && ` · ${selected.error_code}`}
        </div>}
      </div>
      <MessageBody key={selected.id} message={selected} />
      {(selected.blockedRemoteCount > 0 || (selected.unsubscribeLinks?.length || 0) > 0) && <section className="message-safety">
        {selected.blockedRemoteCount > 0 && <p><Shield size={14} />Detected {selected.blockedRemoteCount} remote resource{selected.blockedRemoteCount === 1 ? "" : "s"}. External images require your permission; other remote content stays blocked.</p>}
        {(selected.unsubscribeLinks?.length || 0) > 0 && <div className="unsubscribe-panel">
          <strong>Unsubscribe options</strong>
          <span>Review these links yourself. Flaremail does not open them automatically.</span>
          {(selected.unsubscribeLinks || []).map((link) => {
            const url = safeUnsubscribeUrl(link.url);
            if (!url) return null;
            return <a href={url} target={url.startsWith("mailto:") ? undefined : "_blank"} rel="noreferrer" title={url} key={url}>
              {url.startsWith("mailto:") ? "Send unsubscribe email" : "Open unsubscribe page"}
            </a>;
          })}
        </div>}
      </section>}
      {selected.attachments.length > 0 && <section className="attachments">
        <h3><Paperclip size={14} />{selected.attachments.length} {selected.attachments.length === 1 ? "attachment" : "attachments"}</h3>
        {selected.attachments.map((attachment) => <Attachment key={`${selected.id}:${attachment.id}`} item={attachment} messageId={selected.id} />)}
      </section>}
      <div className="reader-bottom">
        <button className="secondary-button" onClick={() => onRespond(selected, "reply")}><Reply size={16} />Reply</button>
        {selected.to.length + selected.cc.length > 1 &&
          <button className="secondary-button" onClick={() => onRespond(selected, "reply-all")}><ReplyAll size={16} />Reply all</button>}
        <button className="secondary-button" onClick={() => onRespond(selected, "forward")}><Forward size={16} />Forward</button>
        <button className="secondary-button" onClick={() => onCreateEvent(selected)}><CalendarPlus size={16} />Add to calendar</button>
        <a className="quiet-button" href={`/api/messages/${selected.id}/raw`}><Download size={14} />Export .eml</a>
      </div>
    </div>}
  </article>;
}
