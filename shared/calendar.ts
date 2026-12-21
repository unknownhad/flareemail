export interface CalendarEvent {
  id: string;
  version: number;
  title: string;
  location: string;
  notes: string;
  allDay: boolean;
  /** YYYY-MM-DD for all-day events, UTC ISO instants otherwise. End is exclusive. */
  start: string;
  end: string;
}

export const eventLimits = { title: 180, location: 300, notes: 4000 } as const;
export const dayMs = 86400000;

export function isDay(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
