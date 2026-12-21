import { useEffect, useMemo, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, Clock, List, LockKeyhole, MapPin, Menu, Plus, RefreshCw } from "lucide-react";
import { isDay, type CalendarEvent } from "../../shared/calendar";
import { api } from "../api";
import { SidebarFrame } from "../components/Sidebar";
import ThemeControl from "../components/ThemeControl";
import type { Session } from "../types";
import { clockLabel, dayLabel, eventDays, eventTime, localDay, monthGrid, shiftMonth, timeZone } from "./dates";
import EventEditor from "./EventEditor";

type CalendarProps = { session: Session; sessionError: string; refresh: number; onRefresh(): void };
type EventPage = { events: CalendarEvent[]; hasMore: boolean };
const inRange = (day: string) => isDay(day) && day >= "1001-01-01" && day <= "9998-12-31";
const fullDate = (day: string) => dayLabel(day, { weekday: "long", month: "long", day: "numeric", year: "numeric" });

function useCalendar(query: string, refresh: number) {
  const [result, setResult] = useState<{ query: string; events: CalendarEvent[] }>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      const events = [];
      for (;;) {
        const page: EventPage = await api(`/api/calendar/events?${query}&offset=${events.length}`, { signal });
        if (signal.aborted) return;
        if (!Array.isArray(page.events) || (page.hasMore && !page.events.length)) throw new Error("Calendar data is unavailable.");
        events.push(...page.events);
        if (!page.hasMore) break;
      }
      setResult({ query, events });
    }
    setLoading(true);
    setError("");
    load().catch((err) => {
      if (!signal.aborted) setError(err.message);
    }).finally(() => {
      if (!signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [query, refresh]);
  return { events: result?.query === query ? result.events : [], error, loading };
}

function EventItem({ event, onEdit }: { event: CalendarEvent; onEdit(event: CalendarEvent): void }) {
  return <button className={`event-item ${event.allDay ? "all-day" : ""}`} onClick={() => onEdit(event)}>
    <span className="event-time">{eventTime(event)}</span>
    <strong>{event.title}</strong>
    {event.location && <span className="event-location"><MapPin size={13} />{event.location}</span>}
    {event.notes && <span className="event-notes">{event.notes}</span>}
  </button>;
}

export default function CalendarPage({ session, sessionError, refresh, onRefresh }: CalendarProps) {
  const [mobileMenu, setMobileMenu] = useState(false);
  const [selected, setSelected] = useState(() => {
    const hash = window.location.hash.slice(1);
    return inRange(hash) ? hash : localDay();
  });
  const [agenda, setAgenda] = useState(false);
  const [editor, setEditor] = useState<{ event?: CalendarEvent }>();
  const month = selected.slice(0, 7);
  const grid = useMemo(() => monthGrid(month), [month]);
  const { events, loading, error } = useCalendar(grid.query, refresh);
  const today = localDay();
  const entries = useMemo(() => events.map((event) => ({ event, ...eventDays(event) })).sort((a, b) =>
    a.first.localeCompare(b.first) || Number(b.event.allDay) - Number(a.event.allDay) ||
    a.event.start.localeCompare(b.event.start) || a.event.title.localeCompare(b.event.title)), [events]);
  const days = grid.days.map((day) => ({ day, items: entries.filter(({ first, last }) => first <= day && day <= last) }));
  const selectedItems = days.find(({ day }) => day === selected)!.items;
  // A multi-day event belongs to every affected day, but appears just once in the agenda.
  const agendaDays = days.filter(({ day }) => day.startsWith(month)).map(({ day, items }) => ({
    day, items: items.filter(({ first }) => day === first || day === grid.first),
  })).filter(({ items }) => items.length);

  function select(day: string) {
    if (!inRange(day)) return;
    setSelected(day);
    window.history.replaceState(null, "", `#${day}`);
    setMobileMenu(false);
  }
  function add() {
    setMobileMenu(false);
    setEditor({});
  }
  const edit = (event: CalendarEvent) => setEditor({ event });
  const monthTitle = dayLabel(grid.first, { month: "long", year: "numeric" });
  const empty = (text: string) => !error && !loading && <div className="calendar-empty">
    <CalendarDays size={28} /><p>{text}</p>
    <button className="secondary-button" onClick={add}><Plus size={15} />Add event</button>
  </div>;

  return <div className="app calendar-app">
    <SidebarFrame session={session} mobileMenu={mobileMenu} service="calendar" onPrimary={add}>
      <label className="calendar-jump"><span className="section-label">JUMP TO DATE</span>
        <input type="date" aria-label="Jump to date" min="1001-01-01" max="9998-12-31" value={selected}
          onChange={(e) => { if (inRange(e.target.value)) { select(e.target.value); setAgenda(false); } }} />
      </label>
      <div className="calendar-zone"><Clock size={15} /><div>Local time<br /><strong>{timeZone()}</strong></div></div>
    </SidebarFrame>
    {mobileMenu && <button className="sidebar-scrim" aria-label="Close navigation" onClick={() => setMobileMenu(false)} />}
    <main className="workspace calendar-workspace">
      <header className="topbar">
        <button className="icon-button mobile-menu-button" aria-label="Open navigation" onClick={() => setMobileMenu(true)}><Menu size={21} /></button>
        <h1><CalendarDays size={21} />Flare Calendar</h1>
        <button className="icon-button" title="Refresh calendar" aria-label="Refresh calendar" onClick={onRefresh}><RefreshCw size={16} className={loading ? "spin" : ""} /></button>
        <ThemeControl />
        <span className="private-badge"><LockKeyhole size={13} />Private calendar</span>
      </header>
      <div className="calendar-toolbar">
        <h2 aria-live="polite">{monthTitle}</h2>
        <div className="month-navigation">
          <button className="icon-button" aria-label="Previous month" disabled={month === "1001-01"} onClick={() => select(shiftMonth(selected, -1))}><ChevronLeft size={18} /></button>
          <button className="secondary-button" onClick={() => select(localDay())}>Today</button>
          <button className="icon-button" aria-label="Next month" disabled={month === "9998-12"} onClick={() => select(shiftMonth(selected, 1))}><ChevronRight size={18} /></button>
        </div>
        <div className="calendar-views" role="group" aria-label="Calendar view">
          <button className="filter-toggle" aria-pressed={!agenda} onClick={() => setAgenda(false)}><CalendarDays size={14} />Month</button>
          <button className="filter-toggle" aria-pressed={agenda} onClick={() => setAgenda(true)}><List size={15} />Agenda</button>
        </div>
        <button className="primary-button calendar-add" onClick={add}><Plus size={16} />New event</button>
      </div>
      {sessionError && <div role="alert" className="error-banner">{sessionError}<button className="quiet-button" onClick={() => window.location.reload()}>Reload & reconnect</button></div>}
      {error && <div role="alert" className="error-banner">{error}<button className="quiet-button" onClick={onRefresh}>Try again</button></div>}
      {agenda ? <section className="month-agenda" key={month} aria-label="Monthly agenda" aria-busy={loading}>
        {agendaDays.map(({ day, items }) => <div className="agenda-day" key={day}>
          <button onClick={() => { select(day); setAgenda(false); }} className="agenda-day-label">
            {dayLabel(day, { weekday: "short", day: "numeric", month: "short" })}
          </button>
          <div>{items.map(({ event }) => <EventItem key={event.id} event={event} onEdit={edit} />)}</div>
        </div>)}
        {!agendaDays.length && empty("No events this month.")}
      </section> : <div className="calendar-layout">
        <section className="month-grid" aria-label={monthTitle} aria-busy={loading}>
          {grid.days.slice(0, 7).map((day) => <div className="weekday" key={`label-${day}`}>{dayLabel(day, { weekday: "short" })}</div>)}
          {days.map(({ day, items }) => <button key={day} className={`calendar-day ${day.startsWith(month) ? "" : "outside"} ${day === today ? "today" : ""}`}
            aria-pressed={selected === day} aria-current={day === today ? "date" : undefined} disabled={!inRange(day)}
            aria-label={`${fullDate(day)}, ${items.length} event${items.length === 1 ? "" : "s"}`} onClick={() => select(day)}>
            <span className="day-number">{Number(day.slice(-2))}</span>
            {!!items.length && <span className="event-dots" aria-hidden="true">{items.slice(0, 3).map(({ event }) => <i key={event.id} />)}</span>}
            {items.slice(0, 2).map(({ event, first }) => <span key={event.id} title={event.title} className={`day-preview ${event.allDay ? "all-day" : ""}`}>
              {!event.allDay && first === day && <b>{clockLabel(event.start)} </b>}{event.title}
            </span>)}
            {items.length > 2 && <span className="more-events">+{items.length - 2} more</span>}
          </button>)}
        </section>
        <section className="day-schedule" key={selected} aria-label="Selected day" aria-busy={loading}>
          <header>
            <h3>{dayLabel(selected, { weekday: "long", month: "short", day: "numeric" })}</h3>
            <button className="icon-button" aria-label="Add event on selected day" title="Add event" onClick={add}><Plus size={19} /></button>
          </header>
          {selectedItems.map(({ event }) => <EventItem key={event.id} event={event} onEdit={edit} />)}
          {!selectedItems.length && empty("No events on this day.")}
        </section>
      </div>}
      <div className="workspace-footer"><span><LockKeyhole size={12} />Owner-only calendar</span><span>Storage: D1</span></div>
    </main>
    {editor && <EventEditor event={editor.event} day={selected} onClose={() => setEditor(undefined)} onChanged={(event) => {
      setEditor(undefined);
      if (event) select(eventDays(event).first);
      onRefresh();
    }} />}
  </div>;
}
