import dayjs from 'dayjs';
import customParseFormat from 'dayjs/plugin/customParseFormat.js';
import utc from 'dayjs/plugin/utc.js';

dayjs.extend(customParseFormat);
dayjs.extend(utc);

/** Interpret schedules in UTC; incomplete dates use a fixed epoch, never today's date. */
export function ganttDate(raw: string, format: string): number | undefined {
  if (format === 'x' || format === 'X') {
    if (!raw || [...raw].some(ch => !'0123456789.-'.includes(ch))) return undefined;
    const value = Number(raw) * (format === 'X' ? 1000 : 1);
    return Number.isFinite(value) && Math.abs(value) <= 8.64e15 ? value : undefined;
  }
  // Ignore escaped literals when deciding whether the input supplies a year.
  let literal = false, year = false;
  for (const character of format) {
    if (character === '[') literal = true;
    else if (character === ']') literal = false;
    else if (!literal && character === 'Y') year = true;
  }
  if (!year) {
    raw = `1970 ${raw}`;
    format = `YYYY ${format}`;
  }
  const parsed = dayjs.utc(raw, format, true);
  return parsed.isValid() ? parsed.valueOf() : undefined;
}
