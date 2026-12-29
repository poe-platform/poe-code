import { rejectNonIanaTimeZone } from "./time-zone-identifier.js";
import { canonicalizeIntlOffsetZone } from "./intl-offset-zone.js";
import { parseTemporalAnnotations, isTemporalTimeZoneName, validateTemporalOffset } from "./temporal-offset-validation.js";

const digits = (text: string) => text.length > 0 && [...text].every(char => char >= "0" && char <= "9");
const alpha = (char: string) => char >= "A" && char <= "Z" || char >= "a" && char <= "z";

function validDay(year: number, month: number, day: number): boolean {
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const length = month === 2 ? leap ? 29 : 28 : [4, 6, 9, 11].includes(month) ? 30 : 31;
  return month >= 1 && month <= 12 && day >= 1 && day <= length;
}

function dateBody(text: string, yearMonth = false): boolean {
  const signed = text[0] === "+" || text[0] === "-";
  const yearLength = signed ? 7 : 4;
  const year = text.slice(0, yearLength);
  if (year.length !== yearLength || !digits(signed ? year.slice(1) : year) || year === "-000000") return false;
  const suffix = text.slice(yearLength);
  const parts = suffix[0] === "-" ? suffix.slice(1).split("-")
    : yearMonth ? [suffix] : [suffix.slice(0, 2), suffix.slice(2)];
  if (parts.length !== (yearMonth ? 1 : 2) || parts.some(part => part.length !== 2 || !digits(part))) return false;
  return validDay(Number(year), Number(parts[0]), yearMonth ? 1 : Number(parts[1]));
}

function monthDayBody(text: string): boolean {
  const body = text.startsWith("--") ? text.slice(2) : text;
  const parts = body.includes("-") ? body.split("-") : [body.slice(0, 2), body.slice(2)];
  return parts.length === 2 && parts.every(part => part.length === 2 && digits(part))
    && validDay(1972, Number(parts[0]), Number(parts[1]));
}

function clockBody(text: string, allowZ: boolean): { offset?: string; z?: boolean } | undefined {
  let cursor = 0;
  const extended = text[2] === ":";
  for (let component = 0; component < 3; component++) {
    if (component > 0) {
      if (extended) {
        if (text[cursor] !== ":") break;
        cursor++;
      } else if (!digits(text[cursor] ?? "")) break;
    }
    const part = text.slice(cursor, cursor + 2);
    if (part.length !== 2 || !digits(part) || Number(part) > [23, 59, 60][component]) return undefined;
    cursor += 2;
    if (component === 2 && (text[cursor] === "." || text[cursor] === ",")) {
      const start = ++cursor;
      while (digits(text[cursor] ?? "")) cursor++;
      if (cursor === start || cursor - start > 9) return undefined;
    }
  }
  const suffix = text.slice(cursor);
  if (!suffix) return {};
  if (allowZ && (suffix === "Z" || suffix === "z")) return { z: true };
  try { validateTemporalOffset(suffix); return { offset: suffix }; }
  catch (error) { if (!(error instanceof RangeError)) throw error; return undefined; }
}

// ParseTemporalTimeZoneString's complete union of ISO formats. This returns a
// syntactic identifier; callers must still resolve names against IANA data.
// It does not impose Temporal value range limits on the date used as syntax.
export function parseTemporalTimeZoneString(input: string): string {
  if (isTemporalTimeZoneName(input)) { rejectNonIanaTimeZone(input); return input; }
  try {
    const offset = canonicalizeIntlOffsetZone(input);
    if (offset !== undefined) return offset;
  } catch (error) { if (!(error instanceof RangeError)) throw error; }

  const parsed = parseTemporalIsoString(input);
  if (parsed.zone !== undefined) { rejectNonIanaTimeZone(parsed.zone); return parsed.zone; }
  if (parsed.z) return "UTC";
  if (parsed.offset !== undefined) return canonicalizeIntlOffsetZone(parsed.offset)!;
  throw new RangeError("Temporal string has no time zone.");
}

export function parseTemporalCalendarString(input: string): string {
  try { return parseTemporalIsoString(input).calendar ?? "iso8601"; }
  catch (error) { if (!(error instanceof RangeError)) throw error; }
  if (input.split("-").every(part => part.length > 0 && [...part].every(char => alpha(char) || digits(char)))) return input;
  throw new RangeError("Invalid Temporal calendar string.");
}

function parseTemporalIsoString(input: string): { zone?: string; calendar?: string; offset?: string; z?: boolean } {
  const firstBracket = input.indexOf("[");
  const body = firstBracket < 0 ? input : input.slice(0, firstBracket);
  const { zone, calendar } = parseTemporalAnnotations(input, firstBracket);

  let parsed: { offset?: string; z?: boolean } | undefined;
  let partialDate = false;
  const separator = [...body].findIndex(char => char === "T" || char === "t" || char === " ");
  if (separator > 0 && dateBody(body.slice(0, separator))) parsed = clockBody(body.slice(separator + 1), true);
  else if (dateBody(body)) parsed = {};
  else {
    const designated = body[0] === "T" || body[0] === "t";
    // The grammar disallows an undesignated time that is also a valid partial
    // date. Invalid partial dates (e.g. 0230) can still be valid clock times.
    partialDate = !designated && (monthDayBody(body) || dateBody(body, true));
    parsed = partialDate ? {} : clockBody(designated ? body.slice(1) : body, false);
  }
  if (parsed === undefined || partialDate && calendar !== undefined && calendar.toLowerCase() !== "iso8601")
    throw new RangeError("Invalid Temporal time zone string.");
  return { ...parsed, zone, calendar };
}
