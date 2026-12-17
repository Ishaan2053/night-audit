const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** Such as `45 s`, `12 min` or `6 h 5 min`. */
export function duration(ms: number): string {
  if (ms < MINUTE) return `${String(Math.max(0, Math.round(ms / SECOND)))} s`;
  const minutes = Math.floor((ms % HOUR) / MINUTE);
  return ms < HOUR ? `${String(minutes)} min` : `${String(Math.floor(ms / HOUR))} h ${String(minutes)} min`;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** Local time, as `YYYY-MM-DD HH:MM:SS`. */
export function localTime(moment: string): string {
  const date = new Date(moment);
  const day = [String(date.getFullYear()), pad(date.getMonth() + 1), pad(date.getDate())].join("-");
  return `${day} ${[date.getHours(), date.getMinutes(), date.getSeconds()].map(pad).join(":")}`;
}

/** Local time, as `HH:MM`. */
export function clockTime(moment: string): string {
  const date = new Date(moment);
  return [date.getHours(), date.getMinutes()].map(pad).join(":");
}

/** The local time zone at that moment, such as `UTC+05:30`. */
export function utcOffset(moment: string): string {
  const offset = -new Date(moment).getTimezoneOffset();
  const size = Math.abs(offset);
  return `UTC${offset < 0 ? "-" : "+"}${pad(Math.floor(size / 60))}:${pad(size % 60)}`;
}
