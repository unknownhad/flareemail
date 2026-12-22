import { dayMs, isDay, type CalendarEvent } from "../../shared/calendar";

const pad = (number: number) => String(number).padStart(2, "0");
export const localDay = (date = new Date()) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
export const localTime = (date: Date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;
export const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

// Date-only arithmetic uses UTC throughout. Only convert to device time at the
// boundary with a timed event; local days can contain 23 or 25 hours.
export function shiftDay(day: string, amount: number) {
  return new Date(Date.parse(day) + amount * dayMs).toISOString().slice(0, 10);
}

export function shiftMonth(day: string, amount: number) {
  const date = new Date(day);
  const month = date.getUTCMonth() + amount;
  const last = new Date(Date.UTC(date.getUTCFullYear(), month + 1, 0));
  last.setUTCDate(Math.min(date.getUTCDate(), last.getUTCDate()));
  return last.toISOString().slice(0, 10);
}

export function dayLabel(day: string, options: Intl.DateTimeFormatOptions) {
  return new Date(day).toLocaleDateString(undefined, { ...options, timeZone: "UTC" });
}

export function monthGrid(month: string) {
  const first = `${month}-01`;
  const next = shiftMonth(first, 1);
  const from = shiftDay(first, -((new Date(first).getUTCDay() + 6) % 7));
  const weeks = Math.ceil((Date.parse(next) - Date.parse(from)) / (7 * dayMs));
  const to = shiftDay(from, weeks * 7);
  const days = Array.from({ length: weeks * 7 }, (_, i) => shiftDay(from, i));
  const params = new URLSearchParams({
    from, to, start: new Date(`${from}T00:00`).toISOString(), end: new Date(`${to}T00:00`).toISOString(),
  });
  return { days, first, next, query: params.toString() };
}

export function eventDays(event: CalendarEvent) {
  return event.allDay ? { first: event.start, last: shiftDay(event.end, -1) } :
    { first: localDay(new Date(event.start)), last: localDay(new Date(Date.parse(event.end) - 1)) };
}

export const clockLabel = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

export function eventTime(event: CalendarEvent) {
  const { first, last } = eventDays(event);
  const short = (day: string) => dayLabel(day, { day: "numeric", month: "short" });
  if (event.allDay) return first === last ? "All day" : `All day · ${short(first)} – ${short(last)}`;
  const end = localDay(new Date(event.end));
  const times = `${clockLabel(event.start)} – ${clockLabel(event.end)}`;
  return first === end ? times : `${short(first)}, ${clockLabel(event.start)} – ${short(end)}, ${clockLabel(event.end)}`;
}

// A clock time can occur twice. Retain the original instant when moving
// an event or editing its details, even when the UTC offset changes.
export function localDate(day: string, time: string, existing?: string) {
  if (existing) {
    const date = new Date(existing);
    if (localDay(date) === day && localTime(date) === time) return date;
  }
  return new Date(`${day}T${time}`);
}

export function localInstant(day: string, time: string, existing?: string) {
  const date = localDate(day, time, existing);
  if (!isDay(day) || localDay(date) !== day || localTime(date) !== time) {
    throw new Error("This time does not exist in your time zone. Choose a different time.");
  }
  return date.toISOString();
}
