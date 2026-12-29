import { canonicalizeIntlOffsetZone } from "./intl-offset-zone.js";

const digits = (text: string) => text.length > 0 && [...text].every(char => char >= "0" && char <= "9");
const alpha = (char: string) => char >= "A" && char <= "Z" || char >= "a" && char <= "z";

export function isTemporalTimeZoneName(text: string): boolean {
  return text.split("/").every(part => part.length > 0 && (alpha(part[0]) || part[0] === "." || part[0] === "_")
    && [...part].every(char => alpha(char) || digits(char) || "._+-".includes(char)));
}

// Ignored annotations must still satisfy the Temporal string grammar.
export function parseTemporalAnnotations(input: string, firstBracket: number): { zone?: string; calendar?: string } {
  let zone: string | undefined;
  let calendar: string | undefined;
  let calendarCritical = false;
  let position = firstBracket < 0 ? input.length : firstBracket;
  while (position < input.length) {
    if (input[position] !== "[") throw new RangeError("Invalid Temporal annotation.");
    const end = input.indexOf("]", position + 1);
    if (end < 0) throw new RangeError("Unclosed Temporal annotation.");
    const critical = input[position + 1] === "!";
    const annotation = input.slice(position + (critical ? 2 : 1), end);
    const equals = annotation.indexOf("=");
    if (equals < 0) {
      if (position !== firstBracket) throw new RangeError("Time zone annotation must come first.");
      zone = canonicalizeIntlOffsetZone(annotation);
      if (zone === undefined) {
        if (!isTemporalTimeZoneName(annotation)) throw new RangeError("Invalid time zone annotation.");
        zone = annotation;
      }
    } else {
      const key = annotation.slice(0, equals);
      const value = annotation.slice(equals + 1);
      if (!key || !(key[0] >= "a" && key[0] <= "z" || key[0] === "_")
        || [...key].some(char => !(char >= "a" && char <= "z" || digits(char) || char === "_" || char === "-"))
        || !value.split("-").every(part => part.length > 0 && [...part].every(char => alpha(char) || digits(char))))
        throw new RangeError("Invalid Temporal annotation.");
      if (key === "u-ca") {
        if (calendar !== undefined && (critical || calendarCritical)) throw new RangeError("Duplicate critical calendar.");
        if (calendar === undefined) { calendar = value; calendarCritical = critical; }
      } else if (critical) throw new RangeError("Unknown critical annotation.");
    }
    position = end + 1;
  }

  return { zone, calendar };
}

// UTCOffset[+SubMinutePrecision]. Unlike clock seconds, offset seconds cannot
// be 60. The backend currently normalizes overflowing components instead.
export function validateTemporalOffset(input: string): void {
  if (input[0] !== "+" && input[0] !== "-") throw new RangeError("Invalid Temporal offset.");
  let cursor = 1;
  const extended = input[3] === ":";
  for (let component = 0; component < 3; component++) {
    if (component > 0 && extended) {
      if (input[cursor++] !== ":") throw new RangeError("Invalid Temporal offset.");
    }
    const digits = input.slice(cursor, cursor + 2);
    if (digits.length !== 2 || [...digits].some(digit => digit < "0" || digit > "9")
      || Number(digits) > (component === 0 ? 23 : 59)) throw new RangeError("Invalid Temporal offset.");
    cursor += 2;
    if (cursor === input.length) return;
  }
  if (input[cursor] !== "." && input[cursor] !== ",") throw new RangeError("Invalid Temporal offset.");
  const fraction = input.slice(cursor + 1);
  if (fraction.length < 1 || fraction.length > 9 || [...fraction].some(digit => digit < "0" || digit > "9"))
    throw new RangeError("Invalid Temporal offset.");
}

// Validate every annotation before removing ignored ones: the backend has
// an annotation-count limit that the Temporal grammar does not impose.
// Callers charge the input length before this linear scan.
export function prepareTemporalString(input: string, allowTimeOnly = false): string {
  const bracket = input.indexOf("[");
  const body = bracket < 0 ? input : input.slice(0, bracket);
  const { zone, calendar } = parseTemporalAnnotations(input, bracket);
  const source = bracket < 0 ? input : body
    + (zone === undefined ? "" : input.slice(bracket, input.indexOf("]", bracket) + 1))
    + (calendar === undefined ? "" : `[u-ca=${calendar}]`);
  // Standalone minute-precision zone identifiers, not signed expanded years
  // or the -- prefix of a yearless month-day (including basic --MMDD).
  if (body.length <= 6 && !body.startsWith("--") && (body[0] === "+" || body[0] === "-" || body[0] === "−")) {
    canonicalizeIntlOffsetZone(body);
    return source;
  }
  let timeStart = allowTimeOnly ? 0 : -1;
  for (let i = 0; i < body.length; i++) {
    if ((body[i] === "T" || body[i] === "t" || body[i] === " ") && body[i + 1] >= "0" && body[i + 1] <= "9") {
      timeStart = i + 1;
      break;
    }
  }
  if (timeStart < 0) return source;
  for (let i = timeStart; i < body.length; i++) {
    if (body[i] === "+" || body[i] === "-" || body[i] === "−") {
      validateTemporalOffset(body.slice(i));
      return source;
    }
  }
  return source;
}
