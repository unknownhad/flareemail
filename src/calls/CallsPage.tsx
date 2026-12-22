import { useEffect, useState } from "react";
import { CalendarDays, CalendarPlus, Check, Copy, ExternalLink, Link2, Mail, Video } from "lucide-react";
import Workspace, { type PageProps } from "../platform/Workspace";
import { useCalendar } from "../calendar/CalendarPage";
import { dayLabel, eventDays, eventTime, localDay, shiftDay, timeZone } from "../calendar/dates";
import EventEditor from "../calendar/EventEditor";
import Compose from "../Compose";
import { meetOrigin, newRoom, roomLink } from "./meet";

function Join({ link }: { link: string }) {
  return <a className="primary-button" href={link} target="_blank" rel="noopener noreferrer">
    Join call <ExternalLink size={15} />
  </a>;
}

export default function CallsPage({ session, sessionError, refresh, onRefresh }: PageProps) {
  const [room, setRoom] = useState("");
  const [query, setQuery] = useState("");
  const [copy, setCopy] = useState("");
  const [schedule, setSchedule] = useState("");
  const [compose, setCompose] = useState<{ subject: string; text: string }>();
  const [notice, setNotice] = useState("");
  const [now, setNow] = useState(Date.now);
  const today = localDay(new Date(now));
  const to = shiftDay(today, 31);
  const params = new URLSearchParams({ from: today, to, start: new Date(`${today}T00:00`).toISOString(), end: new Date(`${to}T00:00`).toISOString() });
  const { events, error, loading } = useCalendar(params.toString(), refresh);
  const calls = events.filter((event) => roomLink(event.location) && (event.allDay || Date.parse(event.end) > now));
  // Recompute on the next meeting end or local midnight without polling the API.
  const nextChange = calls.reduce((next, event) => event.allDay ? next : Math.min(next, Date.parse(event.end)),
    new Date(`${shiftDay(today, 1)}T00:00`).getTime());
  useEffect(() => {
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, nextChange - Date.now()));
    return () => window.clearTimeout(timer);
  }, [nextChange, refresh]);
  const link = roomLink(query, true);
  const create = () => { setRoom(newRoom()); setCopy(""); setNotice(""); };
  const plan = () => setSchedule(room || newRoom());
  async function copyRoom(url: string) {
    setNotice("");
    try { await navigator.clipboard.writeText(url); setCopy(url); }
    catch { setCopy(""); setNotice(`Copy this meeting link manually: ${url}`); }
  }
  function share(url: string, subject = "Video meeting", when = "") {
    setCompose({ subject, text: `${when ? `${when}\n\n` : ""}Join me on Cloudflare Meet:\n${url}\n\nAnyone with this link can join.` });
  }
  return <Workspace service="calls" session={session} sessionError={sessionError}
    primary={{ icon: Video, label: "New meeting", run: create }} onRefresh={onRefresh} refreshing={loading}
    sidebar={(close) => <nav aria-label="Call actions">
      <button className="nav-item" onClick={() => { close(); plan(); }}><CalendarPlus size={17} />Schedule a call</button>
      <a className="nav-item" href="/calendar"><CalendarDays size={17} />View calendar</a>
    </nav>}>
    <div className="service-body">
      <h2>Video meetings</h2>
      <div className="meeting-grid">
        <section className="workspace-panel meeting-panel">
          <span className="tile-icon"><Video size={23} /></span>
          <h3>{room ? "Your meeting link" : "Start a meeting"}</h3>
          {room ? <>
            <input className="suite-input" aria-label="Meeting link" value={room} readOnly onFocus={(e) => e.target.select()} />
            <div className="meeting-actions">
              <Join link={room} />
              <button className="secondary-button" onClick={() => void copyRoom(room)}>
                {copy === room ? <><Check size={15} />Copied</> : <><Copy size={15} />Copy link</>}
              </button>
              <button className="quiet-button" onClick={() => share(room)}><Mail size={16} />Email link</button>
            </div>
          </> : <>
            <p>Make a link to share now, or add a meeting to your calendar.</p>
            <div><button className="primary-button" onClick={create}><Link2 size={16} />Create link</button></div>
          </>}
          <button className="quiet-button" onClick={plan}><CalendarPlus size={16} />Add to calendar</button>
        </section>
        <section className="workspace-panel meeting-panel">
          <span className="tile-icon warm"><Link2 size={23} /></span>
          <h3>Join a meeting</h3>
          <label htmlFor="join">Cloudflare Meet link or room code</label>
          <input id="join" className="suite-input" autoComplete="off" maxLength={220} placeholder="Paste a link or code" value={query} onChange={(e) => setQuery(e.target.value)} />
          {query && !link && <span role="alert">Use a room code or a {new URL(meetOrigin).hostname} link.</span>}
          <div>{link ? <Join link={link} /> : <button className="primary-button" disabled>Join call <ExternalLink size={15} /></button>}</div>
        </section>
      </div>
      <p className="service-note">Calls open in Cloudflare’s public Meet demo (formerly Orange Meets). Anyone with a room link can join without signing in to Flaremail. Avoid sensitive conversations.</p>
      {notice && <p role="status" className="meeting-notice">{notice}</p>}
      <h3>Next 31 days</h3>
      <section className="workspace-panel" aria-label="Upcoming calls" aria-busy={loading}>
        {error ? <p role="alert">{error}</p> : !calls.length && <p>{loading ? "Checking calendar…" : "No upcoming calls. Add a meeting link to an event to see it here."}</p>}
        {calls.map((event) => {
          const day = eventDays(event).first;
          const url = roomLink(event.location);
          const when = `${dayLabel(day, { month: "short", day: "numeric", year: "numeric" })} · ${eventTime(event)}`;
          return <div className="meeting-row" key={event.id}>
            <a href={`/calendar#${day}`}><strong>{event.title}</strong><small>{when}</small></a>
            <div className="meeting-actions">
              <button className="icon-button" aria-label={`Copy link for ${event.title}`} title="Copy link" onClick={() => void copyRoom(url)}>
                {copy === url ? <Check size={17} /> : <Copy size={17} />}
              </button>
              <button className="icon-button" aria-label={`Email link for ${event.title}`} title="Email link"
                onClick={() => share(url, event.title, event.allDay ? when : `${when} (${timeZone()})`)}><Mail size={17} /></button>
              <Join link={url} />
            </div>
          </div>;
        })}
      </section>
    </div>
    {schedule && <EventEditor day={today} initialLocation={schedule} onClose={() => setSchedule("")} onChanged={(event) => {
      const savedRoom = roomLink(event?.location ?? "");
      setSchedule("");
      setRoom(savedRoom);
      setCopy("");
      setNotice(savedRoom ? "Meeting saved to your calendar." : "Event saved to your calendar.");
      onRefresh();
    }} />}
    {compose && <Compose session={session} initial={{ id: crypto.randomUUID(), from: session.addresses[0], to: [], cc: [], bcc: [], ...compose }}
      onClose={() => setCompose(undefined)} onSent={(message) => { setCompose(undefined); setNotice(message); }} />}
  </Workspace>;
}
