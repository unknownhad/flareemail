import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Mail, PenLine, ShieldCheck, X } from "lucide-react";
import Workspace, { type PageProps } from "./platform/Workspace";
import { api, jsonRequest } from "./api";
import Compose from "./Compose";
import EventEditor from "./calendar/EventEditor";
import { eventDays, localDay } from "./calendar/dates";
import MessageReader from "./components/MessageReader";
import MessageList from "./components/MessageList";
import SpamRules from "./components/SpamRules";
import Sidebar from "./components/Sidebar";
import Topbar from "./components/Topbar";
import { folders } from "./mailbox";
import { messageDraft, type DraftAction } from "./message-draft";
import { useMailCounts } from "./useMailCounts";
import { expiryNotice } from "../shared/retention";
import type { Draft, FullMessage, MailSummary, MessageUpdate } from "./types";

export default function MailPage({ session, sessionError, refresh, onRefresh }: PageProps) {
  const [folder, setFolder] = useState("inbox");
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [mailbox, setMailbox] = useState("");
  const [domain, setDomain] = useState("");
  const [filters, setFilters] = useState({ unread: false, attachments: false });
  const [messages, setMessages] = useState<MailSummary[]>([]);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const { counts, countError } = useMailCounts(domain, mailbox, refresh);
  const [selected, setSelected] = useState<FullMessage>();
  const [selectedId, setSelectedId] = useState("");
  const [readerExpanded, setReaderExpanded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState<React.ReactNode>("");
  const [eventTitle, setEventTitle] = useState<string>();
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [composer, setComposer] = useState<{ draft?: Draft; notice?: string }>();
  const [spamRulesOpen, setSpamRulesOpen] = useState(false);
  const messagesRef = useRef<MailSummary[]>([]);
  const listScope = useRef("");
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (query === debouncedQuery) return;
    const timer = window.setTimeout(() => {
      setDebouncedQuery(query);
      setOffset(0);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [query, debouncedQuery]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 6000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "k" && !document.querySelector('dialog[open], [role="dialog"]')) {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    const { signal } = controller;
    const params = new URLSearchParams({ folder: debouncedQuery ? "all" : folder, offset: String(offset) });
    const scope = new URLSearchParams({ offset: String(offset) });
    if (domain) { params.set("domain", domain); scope.set("domain", domain); }
    if (debouncedQuery) params.set("q", debouncedQuery);
    if (mailbox) { params.set("mailbox", mailbox); scope.set("mailbox", mailbox); }
    if (filters.unread) params.set("unread", "1");
    if (filters.attachments) params.set("attachments", "1");
    if (listScope.current !== params.toString()) {
      listScope.current = params.toString();
      messagesRef.current = [];
      setMessages([]);
      setDrafts([]);
      setHasMore(false);
    }
    function acceptPage(count: number, more: boolean) {
      if (signal.aborted) return false;
      if (offset && !count) {
        setOffset((value) => Math.max(0, value - 50));
        return false;
      }
      setHasMore(more);
      return true;
    }
    const load = folder === "drafts" && !debouncedQuery
      ? api<{ drafts: Draft[]; hasMore: boolean }>(`/api/drafts?${scope}`, { signal }).then((value) => {
        if (!Array.isArray(value?.drafts) || value.drafts.some((draft) =>
          !draft?.id || typeof draft.text !== "string" || typeof draft.subject !== "string" ||
          ![draft.to, draft.cc, draft.bcc].every(Array.isArray))) {
          throw new Error("The mailbox returned an invalid draft list. Try again to reload your drafts.");
        }
        if (acceptPage(value.drafts.length, value.hasMore)) setDrafts(value.drafts);
      })
      : api<{ messages: MailSummary[]; hasMore: boolean }>(`/api/messages?${params}`, { signal }).then((value) => {
        if (!Array.isArray(value.messages)) throw new Error("The mailbox returned an invalid message list. Reload to reconnect.");
        if (acceptPage(value.messages.length, value.hasMore)) {
          messagesRef.current = value.messages;
          setMessages(value.messages);
        }
      });
    load.catch((err) => {
      if (!signal.aborted) setError(err.message);
    }).finally(() => {
      if (!signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [session, folder, debouncedQuery, mailbox, domain, refresh, offset, filters]);

  useEffect(() => {
    if (!selectedId) {
      setSelected(undefined);
      return;
    }
    const controller = new AbortController();
    setReading(true);
    setSelected((current) => current?.id === selectedId ? current : undefined);
    api<FullMessage>(`/api/messages/${selectedId}/open`, { ...jsonRequest("POST", {}), signal: controller.signal }).then((message) => {
      if (controller.signal.aborted) return;
      setSelected(message);
      // Reload the scoped count and refill a filtered page after marking read.
      if (!message.unread && messagesRef.current.find((item) => item.id === message.id)?.unread) {
        setMessages((items) => items.map((item) => item.id === message.id ? { ...item, unread: 0 } : item));
        onRefresh();
      }
    }).catch((err) => {
      if (!controller.signal.aborted) {
        setError(err.message);
        setSelectedId("");
      }
    }).finally(() => {
      if (!controller.signal.aborted) setReading(false);
    });
    return () => controller.abort();
  }, [selectedId, onRefresh]);

  // Refresh a processing message when the list shows that its status changed.
  // Polling must never repeat the read mutation or keep downloading large bodies.
  const listedStatus = messages.find((item) => item.id === selectedId)?.status;
  useEffect(() => {
    if (!selected || selected.id !== selectedId || selected.status === listedStatus) return;
    // The unread filter can remove a newly opened message before parsing finishes.
    if (!listedStatus && !["pending", "preparing", "sending", "queued"].includes(selected.status)) return;
    const controller = new AbortController();
    api<FullMessage>(`/api/messages/${selectedId}`, { signal: controller.signal }).then((message) => {
      if (!controller.signal.aborted) setSelected(message);
    }).catch((err) => {
      if (!controller.signal.aborted) setError(err.message);
    });
    return () => controller.abort();
  }, [listedStatus, selected?.status, selected?.id, selectedId, refresh]);

  const patch = useCallback(async (message: MailSummary, update: Record<string, unknown>) => {
    try {
      await api(`/api/messages/${message.id}`, jsonRequest("PATCH", update));
      if (update.folder || update.unread === true) {
        setSelectedId((id) => id === message.id ? "" : id);
        setToast(typeof update.folder === "string" ? `Moved to ${update.folder}. ${expiryNotice(update.folder)}`.trim() : "Marked as unread.");
      } else {
        setSelected((value) => value?.id === message.id
          ? { ...value, ...update, starred: update.starred === undefined ? value.starred : Number(update.starred) } as FullMessage
          : value);
      }
      onRefresh();
    } catch (err) {
      setError((err as Error).message);
    }
  }, [onRefresh]);

  async function bulkPatch(ids: string[], changes: MessageUpdate) {
    setError("");
    try {
      await api("/api/messages/bulk", jsonRequest("POST", { ids, changes }));
      if (ids.includes(selectedId)) {
        if (changes.folder || changes.unread === true) setSelectedId("");
        else setSelected((value) => value && {
          ...value,
          unread: changes.unread === undefined ? value.unread : Number(changes.unread),
        });
      }
      const action = changes.folder ? `Moved to ${changes.folder}` : changes.unread ? "Marked unread" : "Marked read";
      setToast(`${action}: ${ids.length} message${ids.length === 1 ? "" : "s"}. ${expiryNotice(changes.folder || "")}`.trim());
      onRefresh();
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    }
  }

  function navigate(id: string) {
    setFolder(id);
    setFilters({ unread: false, attachments: false });
    setOffset(0);
    setSelectedId("");
    setReaderExpanded(false);
    setQuery("");
  }

  function changeDomain(value: string) {
    setDomain(value);
    setMailbox("");
    setOffset(0);
    setSelectedId("");
    setReaderExpanded(false);
  }

  function respond(message: FullMessage, action: DraftAction) {
    setComposer(messageDraft(message, session.addresses, action));
  }

  const domains = [...new Set(session.addresses.map((address) => address.split("@")[1]))].sort();
  const visibleAddresses = session.addresses.filter((address) => !domain || address.split("@")[1] === domain);
  const title = debouncedQuery ? "Search results" : folders.find((item) => item.id === folder)?.label || "Inbox";
  const viewingDrafts = folder === "drafts" && !debouncedQuery;
  const openComposer = () => setComposer({});

  return <Workspace service="mail" session={session} sessionError={sessionError} className={selectedId ? "message-open" : ""}
    primary={{ label: "Compose", icon: PenLine, run: openComposer }}
    sidebar={(close) => <Sidebar folder={folder} searching={!!debouncedQuery} counts={counts} domain={domain} domains={domains}
      onDomainChange={(value) => { changeDomain(value); close(); }} onNavigate={(id) => { navigate(id); close(); }}
      onSpamRules={() => { setSpamRulesOpen(true); close(); }} />}
    header={<Topbar domain={domain} domains={domains} onDomainChange={changeDomain} query={query} searchRef={searchRef}
      onQueryChange={(value) => { setQuery(value); setSelectedId(""); setReaderExpanded(false); }} />}>
      <div className="workspace-heading">
        <div><h1>{title}</h1>{folder === "inbox" && !debouncedQuery
          ? <p className="inbox-stats" aria-live="polite">{countError ? "Counts unavailable" : counts.inbox === undefined ? "Counting messages…" :
            <><strong>{counts.inbox.toLocaleString()} unread</strong> · {counts.inboxTotal.toLocaleString()} total</>}</p>
          : <p>{debouncedQuery ? `Messages matching “${debouncedQuery}”` : viewingDrafts ? "Drafts saved to your account." :
            expiryNotice(folder) || "Messages in this folder."}</p>}</div>
        <label className="mailbox-filter"><Mail size={15} /><select aria-label="Filter mailbox address" value={mailbox}
          onChange={(event) => { setMailbox(event.target.value); setOffset(0); setSelectedId(""); setReaderExpanded(false); }}>
          {["", ...visibleAddresses].map((address) => <option value={address} key={address}>{address || "All addresses"}</option>)}
        </select><ChevronDown size={14} /></label>
      </div>
      {!session.sendingEnabled && <div className="setup-banner"><ShieldCheck size={17} /><span>Sending is disabled. Finish Cloudflare Email Sending setup and confirm permitted use to enable it.</span></div>}
      {error && <div className="error-banner" role="alert">{error}<button className="icon-button" aria-label="Dismiss error" onClick={() => setError("")}><X size={16} /></button></div>}
      <div className={`mail-layout ${selectedId ? "has-reader" : ""} ${selectedId && readerExpanded ? "reader-expanded" : ""}`}>
        <MessageList title={title} folder={folder} mailbox={mailbox} domain={domain} query={query} debouncedQuery={debouncedQuery}
          viewingDrafts={viewingDrafts} messages={messages} drafts={drafts} selectedId={selectedId}
          filters={filters} onFiltersChange={(next) => { setFilters(next); setOffset(0); setSelectedId(""); setReaderExpanded(false); }}
          loading={loading} error={error} offset={offset} hasMore={hasMore}
          onSelectMessage={(id) => { setSelectedId(id); setReaderExpanded(false); }}
          onExpandMessage={(id) => { setSelectedId(id); setReaderExpanded(true); }}
          onOpenDraft={(draft) => setComposer({ draft })} onPatch={patch} onBulkPatch={bulkPatch}
          onResetFilters={() => { changeDomain(""); setQuery(""); setFilters({ unread: false, attachments: false }); }}
          onRefresh={onRefresh} onCompose={openComposer}
          onPrevious={() => setOffset(Math.max(0, offset - 50))} onNext={() => setOffset(offset + 50)} />
        {selectedId && <MessageReader selected={selected} reading={reading} expanded={readerExpanded}
          onToggleExpanded={() => setReaderExpanded((value) => !value)}
          onCreateEvent={(message) => setEventTitle(message.subject)}
          onClose={() => { setSelectedId(""); setReaderExpanded(false); }} onPatch={patch} onRespond={respond} />}
      </div>
    {toast && <div className="toast" role="status"><Check size={17} />{toast}<button className="icon-button" aria-label="Dismiss notification" onClick={() => setToast("")}><X size={15} /></button></div>}
    {eventTitle !== undefined && <EventEditor day={localDay()} initialTitle={eventTitle} onClose={() => setEventTitle(undefined)}
      onChanged={(event) => {
        setEventTitle(undefined);
        if (event) setToast(<>Event saved. <a href={`/calendar#${eventDays(event).first}`}>View calendar</a></>);
      }} />}
    {spamRulesOpen && <SpamRules onClose={() => setSpamRulesOpen(false)} onChanged={onRefresh} />}
    {composer && <Compose initial={composer.draft} notice={composer.notice} session={session} defaultFrom={mailbox || visibleAddresses[0]} onClose={() => setComposer(undefined)}
      onSent={(message) => { setComposer(undefined); setToast(message); onRefresh(); }} />}
  </Workspace>;
}
