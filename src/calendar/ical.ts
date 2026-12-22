import type { CalendarEvent } from "../../shared/calendar";

const text = (value: string) => value.replace(/\\/g, "\\\\").replace(/\r\n?|\n/g, "\\n").replace(/[,;]/g, "\\$&");
const utc = (value: string) => new Date(value).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");

// RFC 5545 lines fold at 75 octets including the continuation space.
function fold(value: string) {
  const encoder = new TextEncoder();
  let length = 0;
  let result = "";
  for (const letter of value) {
    const width = encoder.encode(letter).length;
    if (length + width > 75) { result += "\r\n "; length = 1; }
    result += letter;
    length += width;
  }
  return result;
}

export function calendarText(events: CalendarEvent[]) {
  const stamp = utc(new Date().toISOString());
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Flaremail//Flare Calendar//EN"];
  for (const event of events) {
    const date = (value: string) => event.allDay ? `;VALUE=DATE:${value.replaceAll("-", "")}` : `:${utc(value)}`;
    lines.push("BEGIN:VEVENT", `UID:${text(event.id)}`, `DTSTAMP:${stamp}`, `SEQUENCE:${event.version - 1}`,
      `DTSTART${date(event.start)}`, `DTEND${date(event.end)}`, `SUMMARY:${text(event.title)}`);
    if (event.location) lines.push(`LOCATION:${text(event.location)}`);
    if (event.notes) lines.push(`DESCRIPTION:${text(event.notes)}`);
    lines.push("END:VEVENT");
  }
  return [...lines, "END:VCALENDAR", ""].map(fold).join("\r\n");
}

export function downloadCalendar(events: CalendarEvent[]) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([calendarText(events)], { type: "text/calendar;charset=utf-8" }));
  link.download = "flare-calendar.ics";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
