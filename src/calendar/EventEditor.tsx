import { useEffect, useRef, useState, type FormEvent } from "react";
import { Clock, Download, Trash2, Video, X } from "lucide-react";
import { downloadCalendar } from "./ical";
import { newRoom, roomLink } from "../calls/meet";
import { eventLimits, isDay, type CalendarEvent } from "../../shared/calendar";
import { api, jsonRequest } from "../api";
import { localDate, localDay, localInstant, localTime, shiftDay, timeZone } from "./dates";

type EditorProps = {
  day: string;
  event?: CalendarEvent;
  initialTitle?: string;
  initialLocation?: string;
  initialHour?: number;
  onClose(): void;
  onChanged(event?: CalendarEvent): void;
};

function initialFields(day: string, event?: CalendarEvent, initialTitle = "", initialLocation = "", initialHour?: number) {
  const now = new Date();
  const hour = initialHour ?? (day === localDay(now) ? Math.min(23, now.getHours() + 1) : 9);
  const start = event && !event.allDay ? new Date(event.start) : new Date(`${day}T${String(hour).padStart(2, "0")}:00`);
  const end = event && !event.allDay ? new Date(event.end) : new Date(start.getTime() + 3600000);
  return {
    title: event?.title ?? initialTitle.replace(/[\x00-\x1f\x7f]/g, " ").slice(0, eventLimits.title),
    location: event?.location ?? initialLocation, notes: event?.notes ?? "", allDay: event?.allDay ?? false,
    startDay: event?.allDay ? event.start : localDay(start),
    endDay: event?.allDay ? shiftDay(event.end, -1) : localDay(end),
    startTime: localTime(start), endTime: localTime(end),
    endInstant: end.toISOString(),
  };
}

export default function EventEditor({ day, event, initialTitle, initialLocation, initialHour, onClose, onChanged }: EditorProps) {
  const [id] = useState(() => event?.id ?? crypto.randomUUID());
  const [form, setForm] = useState(() => initialFields(day, event, initialTitle, initialLocation, initialHour));
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLInputElement>(null);
  const path = `/api/calendar/events/${id}`;

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    title.current?.focus();
    return () => element.close();
  }, []);

  function moveStart(startDay: string, startTime: string) {
    const original = event?.allDay ? undefined : event?.start;
    const previous = localDate(form.startDay, form.startTime, original);
    const end = localDate(form.endDay, form.endTime, form.endInstant);
    const next = localDate(startDay, startTime, original);
    if (form.allDay) {
      setForm({ ...form, startDay, endDay: form.endDay === form.startDay || form.endDay < startDay ? startDay : form.endDay });
    } else if (Number.isFinite(next.getTime()) && end > previous) {
      const finish = new Date(next.getTime() + end.getTime() - previous.getTime());
      setForm({ ...form, startDay, startTime, endDay: localDay(finish), endTime: localTime(finish), endInstant: finish.toISOString() });
    } else setForm({ ...form, startDay, startTime });
  }

  function toggleAllDay(allDay: boolean) {
    const midnight = form.endTime === "00:00" && form.startDay < form.endDay && isDay(form.endDay);
    const endDay = allDay && midnight ? shiftDay(form.endDay, -1) : form.endDay;
    setForm({ ...form, allDay, endDay, ...(!allDay && form.startTime >= form.endTime && form.startDay === endDay
      ? { startTime: "09:00", endTime: "10:00" } : {}) });
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      if (deleting && event) {
        await api(path, jsonRequest("DELETE", { version: event.version }));
        onChanged();
        return;
      }
      const { allDay, startDay, endDay, startTime, endTime, title, location, notes } = form;
      if (!title.trim()) throw new Error("Enter an event title.");
      if (!isDay(startDay) || !isDay(endDay)) throw new Error("Choose valid dates.");
      const start = allDay ? startDay : localInstant(startDay, startTime, event?.allDay ? undefined : event?.start);
      const end = allDay ? shiftDay(endDay, 1) : localInstant(endDay, endTime, form.endInstant);
      if (end <= start) throw new Error("Choose an end after the start.");
      const result = await api<{ event: CalendarEvent }>(path, jsonRequest("PUT", {
        version: event?.version ?? 0, title, location, notes, allDay, start, end,
      }));
      onChanged(result.event);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <dialog ref={dialog} className="event-editor" aria-labelledby="event-heading" onCancel={(e) => {
    e.preventDefault();
    if (!busy) deleting ? setDeleting(false) : onClose();
  }}>
    <form onSubmit={submit}>
      <header className="compose-titlebar">
        <h2 id="event-heading">{deleting ? "Delete event?" : event ? "Edit event" : "New event"}</h2>
        <button type="button" className="icon-button" aria-label="Close event editor" disabled={busy} onClick={onClose}><X size={19} /></button>
      </header>
      <fieldset disabled={busy}>
        {deleting ? <p>“{event?.title}” will be permanently deleted from your calendar.</p> : <>
          <label>Title<input ref={title} required maxLength={eventLimits.title} value={form.title}
            placeholder="Event title" onChange={(e) => setForm({ ...form, title: e.target.value })} /></label>
          <label className="all-day-field"><input type="checkbox" checked={form.allDay} onChange={(e) => toggleAllDay(e.target.checked)} />All day</label>
          <div className="event-dates">
            <label>Start date<input type="date" required min="1001-01-01" max="9998-12-31" value={form.startDay}
              onChange={(e) => moveStart(e.target.value, form.startTime)} /></label>
            {!form.allDay && <label>Start time<input type="time" required value={form.startTime} onChange={(e) => moveStart(form.startDay, e.target.value)} /></label>}
            <label>End date<input type="date" required min="1001-01-01" max="9998-12-31" value={form.endDay}
              onChange={(e) => setForm({ ...form, endDay: e.target.value })} /></label>
            {!form.allDay && <label>End time<input type="time" required value={form.endTime}
              onChange={(e) => setForm({ ...form, endTime: e.target.value })} /></label>}
          </div>
          <div className="calendar-hint"><Clock size={14} />{form.allDay ? "Includes the end date." : `Local time · ${timeZone()}`}</div>
          <label>Location<input maxLength={eventLimits.location} value={form.location} placeholder="Optional"
            onChange={(e) => setForm({ ...form, location: e.target.value })} /></label>
          {!form.location && <button className="quiet-button add-room" type="button" onClick={() => setForm({ ...form, location: newRoom() })}>
            <Video size={16} />Add Flare Calls link
          </button>}
          {roomLink(form.location) && <span className="calendar-hint">Cloudflare Meet demo · Anyone with the link can join.</span>}
          <label>Notes<textarea rows={3} maxLength={eventLimits.notes} value={form.notes} placeholder="Optional"
            onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
          {event && <button type="button" className="quiet-button export-event" onClick={() => downloadCalendar([event])}>
            <Download size={15} />Download saved event (.ics)
          </button>}
          <div className="calendar-hint">Private event. No invitations will be sent.</div>
        </>}
        {error && <div className="inline-error" role="alert">{error}</div>}
        <div className="event-actions">
          {event && !deleting && <button className="quiet-button delete-event" type="button"
            onClick={() => { setDeleting(true); setError(""); }}><Trash2 size={15} />Delete</button>}
          <button className="secondary-button" type="button"
            onClick={() => { if (deleting) { setDeleting(false); setError(""); } else onClose(); }}>{deleting ? "Keep event" : "Cancel"}</button>
          <button className={`primary-button ${deleting ? "confirm-delete" : ""}`} type="submit">
            {deleting ? "Delete event" : busy ? "Saving…" : "Save event"}
          </button>
        </div>
      </fieldset>
    </form>
  </dialog>;
}
