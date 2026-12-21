import { useLayoutEffect, useRef } from "react";
import { Plus } from "lucide-react";
import type { CalendarEvent } from "../../shared/calendar";
import { dayLabel, eventTime, localDay } from "./dates";

export default function WeekView({ days, selected, onSelect, onEdit, onAdd }: {
  days: { day: string; items: { event: CalendarEvent; first: string }[] }[];
  selected: string;
  onSelect(day: string): void;
  onEdit(event: CalendarEvent): void;
  onAdd(day: string, hour: number): void;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const today = localDay();
  useLayoutEffect(() => {
    const el = scroll.current!;
    const morning = el.querySelector<HTMLElement>('[data-hour="7"]')!;
    el.scrollTop = morning.offsetTop - el.querySelector("header")!.offsetHeight;
    const current = el.querySelector<HTMLElement>('[aria-pressed="true"]')!;
    el.scrollLeft = current.offsetLeft - (el.clientWidth - current.clientWidth) / 2;
  }, [days[0].day]);
  const slots = days.map(({ day, items }) => {
    const hours = Array.from({ length: 24 }, () => [] as CalendarEvent[]);
    const allDay = [];
    for (const { event, first } of items) {
      if (event.allDay || first < day) allDay.push(event);
      else hours[new Date(event.start).getHours()].push(event);
    }
    return { day, hours, allDay, label: dayLabel(day, { weekday: "long", month: "long", day: "numeric" }) };
  });
  const show = (event: CalendarEvent) => <button type="button" onClick={() => onEdit(event)} key={event.id}
    className={`event-item ${event.allDay ? "all-day" : ""}`} title={`${event.title} · ${eventTime(event)}`}>
    <strong>{event.title}</strong><span>{eventTime(event)}</span>
  </button>;
  return <section ref={scroll} className="week-view workspace-panel" aria-label="Weekly calendar">
    <header>
      <div className="week-row">
        <span className="hour-label">Local</span>
        {slots.map(({ day }) => <button key={day} onClick={() => onSelect(day)}
          aria-pressed={day === selected} aria-current={day === today ? "date" : undefined}
          className="week-date">
          {dayLabel(day, { weekday: "short", day: "numeric", month: "short" })}
        </button>)}
      </div>
      {slots.some(({ allDay }) => allDay.length > 0) && <div className="week-row">
        <span className="hour-label">All day</span>
        {slots.map(({ day, allDay }) => <div className="week-cell" key={day}>{allDay.map(show)}</div>)}
      </div>}
    </header>
    {Array.from({ length: 24 }, (_, hour) => {
      const stamp = `${String(hour).padStart(2, "0")}:00`;
      return <div className="week-row" data-hour={hour} key={hour}>
        <span className="hour-label">{stamp}</span>
        {slots.map(({ day, hours, label }) => {
          const valid = new Date(`${day}T${stamp}`).getHours() === hour && day >= "1001-01-01" && day <= "9998-12-31";
          return <div key={day} className={`week-cell ${selected === day ? "current" : ""}`}>
            {hours[hour].map(show)}
            {valid && <button className="new-slot" type="button" onClick={() => onAdd(day, hour)}
              aria-label={`Add event ${label} at ${stamp}`}><Plus size={15} /></button>}
          </div>;
        })}
      </div>;
    })}
  </section>;
}
