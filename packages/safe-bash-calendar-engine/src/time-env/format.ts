import type { CommandContext } from "safe-bash-contracts";
import { dateEra, dateLocale } from "./locale.js";
import { utf8ByteLength } from "safe-bash-byte-engine";
import { checkSize, CommandFailure, type TimeEnvLimits } from "./shared.js";
import { floorDivide, monthNames, nanosecondsPerSecond, TimeZone, utcMilliseconds, weekdayNames } from "./calendar.js";

/** Keeps returned date output admitted until its consumer has finished. */
export class DateFormatMemory {
  private readonly releases = new Set<() => void>();

  constructor(readonly budget: CommandContext["memoryBudget"]) {}

  reserve(bytes: number): (() => void) | undefined {
    const release = this.budget?.reserve(bytes);
    if (!release) return undefined;
    const retire = () => {
      if (this.releases.delete(retire)) release();
    };
    this.releases.add(retire);
    return retire;
  }

  [Symbol.dispose](): void {
    for (const release of this.releases) release();
    this.releases.clear();
  }
}

function offsetText(offset: number, colons: number, unknownZone: boolean): { value: string; width: number } {
  const sign = offset < 0 || unknownZone ? "-" : "+";
  const total = Math.abs(offset);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total % 3600 / 60).toString().padStart(2, "0");
  const seconds = (total % 60).toString().padStart(2, "0");
  if (colons === 0) return { value: `${sign}${hours * 100 + Number(minutes)}`, width: 5 };
  if (colons === 2 || (colons === 3 && seconds !== "00")) return { value: `${sign}${hours}:${minutes}:${seconds}`, width: 9 };
  if (colons === 1 || minutes !== "00") return { value: `${sign}${hours}:${minutes}`, width: 6 };
  return { value: `${sign}${hours}`, width: 3 };
}

// GNU date and Bash/glibc strftime have distinct direct year defaults.
export function formatDate(format: string | undefined, instant: bigint, zone: TimeZone, limits: TimeEnvLimits, localeName?: string, clockResolutionNanoseconds?: number, checkBudget?: () => void, memory?: DateFormatMemory, yearFormat?: "date" | "strftime"): string;
export function formatDate(format: Uint8Array, instant: bigint, zone: TimeZone, limits: TimeEnvLimits, localeName?: string, clockResolutionNanoseconds?: number, checkBudget?: () => void, memory?: DateFormatMemory, yearFormat?: "date" | "strftime"): Uint8Array;
export function formatDate(format: string | Uint8Array | undefined, instant: bigint, zone: TimeZone, limits: TimeEnvLimits, localeName?: string, clockResolutionNanoseconds?: number, checkBudget?: () => void, memory?: DateFormatMemory, yearFormat?: "date" | "strftime"): string | Uint8Array;
export function formatDate(format: string | Uint8Array | undefined, instant: bigint, zone: TimeZone, limits: TimeEnvLimits, localeName = "C", clockResolutionNanoseconds = 1_000_000, checkBudget?: () => void, memory?: DateFormatMemory, yearFormat: "date" | "strftime" = "date"): string | Uint8Array {
  // Recursive locale patterns describe the same instant. Keep their immutable
  // calendar context local to this call, after the existing budget admission.
  let context: {
    fields: ReturnType<TimeZone["fields"]>;
    locale: ReturnType<typeof dateLocale>;
    era: ReturnType<typeof dateEra>;
  } | undefined;
  return render(format, memory, yearFormat);

  function render(format: string, memory: DateFormatMemory | undefined, yearFormat: "date" | "strftime"): string;
  function render(format: string | Uint8Array | undefined, memory: DateFormatMemory | undefined, yearFormat: "date" | "strftime"): string | Uint8Array;
  function render(format: string | Uint8Array | undefined, memory: DateFormatMemory | undefined, yearFormat: "date" | "strftime"): string | Uint8Array {
    checkBudget?.();
    using temporary = memory?.budget ? new DateFormatMemory(memory.budget) : undefined;
    // UTF-16 workspace for bounded numeric fields, nano/time strings, and locale lookup.
    temporary?.reserve(2 * (128 + localeName.length * 3));
    const fields = context?.fields ?? zone.fields(instant);
    const unknownZone = fields.offset === 0 && fields.zone.startsWith("-");
    const locale = context ? context.locale : dateLocale(localeName);
    format ??= locale?.date_fmt ?? "%a %b %e %T %Z %Y";
    // Only directive syntax is text. Never decode literal or unknown-conversion bytes.
    const at = (offset: number): string => typeof format === "string" ? format[offset] ?? ""
      : offset < format.length ? String.fromCharCode(format[offset]!) : "";
    if (temporary) {
      for (const entry of locale?.era ?? []) temporary.reserve(entry.length * 6);
    }
    const era = context ? context.era : dateEra(locale, fields.year, fields.month, fields.day);
    const expand = (pattern: string, token: DateFormatMemory | undefined): string => {
      context ??= { fields, locale, era };
      using nested = temporary ? new DateFormatMemory(memory?.budget) : undefined;
      // GNU date delegates locale patterns to libc, including their year fields.
      const value = render(pattern, nested, "strftime");
      // The slice and subsequent case/sign transforms can overlap the nested result.
      token?.reserve(value.length * 2 * 4 * 3);
      return value.slice(0, -1);
    };
    // Numeric directives fit in 32 code units; locale names and TZ labels can be longer.
    let tokenUnits = Math.max(32, fields.zone.length);
    if (temporary && locale) {
      for (const values of [locale.abday, locale.day, locale.abmon, locale.mon, locale.alt_mon, locale.ab_alt_mon, locale.am_pm, locale.alt_digits]) {
        for (const value of values ?? []) tokenUnits = Math.max(tokenUnits, value.length);
      }
      tokenUnits = Math.max(tokenUnits, era?.name.length ?? 0);
    }
    // Derive values only when a parsed directive uses them, once per call.
    // Gregorian weekdays repeat every 400 years. Keep helper dates inside the
    // Date range even when the actual year starts or ends outside that range.
    let calendarYear: number | undefined;
    const getCalendarYear = (): number => calendarYear ??= 2000 + (fields.year % 400 + 400) % 400;
    let midnight: number | undefined;
    const getMidnight = (): number => midnight ??= utcMilliseconds({ ...fields, year: getCalendarYear(), hour: 0, minute: 0, second: 0 });
    let weekday: number | undefined;
    const getWeekday = (): number => weekday ??= new Date(getMidnight()).getUTCDay();
    let ordinal: number | undefined;
    const getOrdinal = (): number => ordinal ??= Math.floor((getMidnight() - utcMilliseconds({ ...fields, year: getCalendarYear(), month: 1, day: 1, hour: 0, minute: 0, second: 0 })) / 86400000) + 1;
    let thursday: Date | undefined;
    const getThursday = (): Date => thursday ??= new Date(getMidnight() + (3 - (getWeekday() + 6) % 7) * 86400000);
    let isoYear: number | undefined;
    const getIsoYear = (): number => isoYear ??= fields.year + getThursday().getUTCFullYear() - getCalendarYear();
    let isoWeek: number | undefined;
    const getIsoWeek = (): number => isoWeek ??= 1 + Math.floor((getThursday().getTime() - utcMilliseconds({ year: getThursday().getUTCFullYear(), month: 1, day: 1, hour: 0, minute: 0, second: 0 })) / 604800000);
    let nano: string | undefined;
    const getNano = (): string => nano ??= (instant - floorDivide(instant, nanosecondsPerSecond) * nanosecondsPerSecond).toString().padStart(9, "0");
    const shortYear = yearFormat === "strftime" ? (fields.year % 100 + 100) % 100 : Math.abs(fields.year % 100);
    const number = (value: number, width = 2, padding = "0"): string => value < 0 && padding === "0" ? `-${Math.abs(value).toString().padStart(Math.max(0, width - 1), padding)}` : value.toString().padStart(width, padding);
    let time: string | undefined;
    const getTime = (): string => time ??= `${number(fields.hour)}:${number(fields.minute)}:${number(fields.second)}`;
    let hour12: number | undefined;
    const getHour12 = (): number => hour12 ??= fields.hour % 12 || 12;
    let meridian: string | undefined;
    const getMeridian = (): string => meridian ??= locale?.am_pm[fields.hour < 12 ? 0 : 1] ?? (fields.hour < 12 ? "AM" : "PM");
    const pieces: (string | Uint8Array)[] = [];
    let size = 0, units = 0;
    const append = (value: string): void => {
      size += utf8ByteLength(value);
      checkSize(size + 1, limits.maxOutputBytes, "output");
      temporary?.reserve(value.length * 2 + 8);
      units += value.length;
      pieces.push(value);
    };
    const literal = (start: number, end: number): void => {
      if (start === end) return;
      // Admit the substring and its retained array slot before slicing.
      temporary?.reserve((typeof format === "string" ? (end - start) * 2 : 0) + 8);
      const value = typeof format === "string" ? format.slice(start, end) : format.subarray(start, end);
      size += typeof value === "string" ? utf8ByteLength(value) : value.length;
      checkSize(size + 1, limits.maxOutputBytes, "output");
      units += value.length;
      pieces.push(value);
    };
    for (let offset = 0; offset < format.length;) {
      checkBudget?.();
      const next = typeof format === "string" ? format.indexOf("%", offset) : format.indexOf(37, offset);
      if (next < 0) { literal(offset, format.length); break; }
      literal(offset, next);
      offset = next + 1;
      let padding: string | undefined, plus = false, upper = false, swap = false;
      while (offset < format.length && "-_0+^#".includes(at(offset))) {
        checkBudget?.();
        const flag = at(offset++);
        if (flag === "^") upper = true;
        else if (flag === "#") swap = true;
        else {
          padding = flag === "-" ? "" : flag === "_" ? " " : "0";
          plus = flag === "+";
        }
      }
      let width: number | undefined;
      while (offset < format.length && at(offset) >= "0" && at(offset) <= "9") {
        checkBudget?.();
        width = (width ?? 0) * 10 + at(offset++).charCodeAt(0) - 48;
      }
      if (width !== undefined) checkSize(width, limits.maxFormatWidth, "format width");
      let colons = 0;
      while (at(offset) === ":") { checkBudget?.(); colons++; offset++; }
      const modifier = at(offset) === "E" || at(offset) === "O" ? at(offset++) : undefined;
      const code = at(offset++);
      if (!code) { literal(next, format.length); break; }
      if (colons > 3 || (colons && code !== "z")) { literal(next, offset); continue; }
      if (code !== "%" && modifier && !(modifier === "E" ? "cCxXyY" : "bBhCdeHImMpSuUVwWy").includes(code)) throw new CommandFailure(`unsupported date format modifier: %${modifier}${code}`);
      using token = temporary ? new DateFormatMemory(memory?.budget) : undefined;
      // Raw value, case mapping (up to three code units per unit), sign and padding
      // temporaries. Width-dependent storage is admitted separately after output checks.
      token?.reserve(2 * 4 * (tokenUnits * 3 + offset - next));
      let value: string, defaultWidth = 0, defaultPadding = "0";
      switch (code) {
        case "%": value = offset === next + 2 ? "%" : typeof format === "string" ? format.slice(next, offset)
          : new TextDecoder().decode(format.subarray(next, offset)); break;
        case "a": value = (locale?.abday[getWeekday()] ?? weekdayNames[getWeekday()]!.slice(0, 3)); break;
        case "A": value = locale?.day[getWeekday()] ?? weekdayNames[getWeekday()]!; break;
        case "b": case "h": value = (modifier === "O" ? locale?.ab_alt_mon?.[fields.month - 1] : undefined)
          ?? locale?.abmon[fields.month - 1] ?? monthNames[fields.month - 1]!.slice(0, 3); break;
        case "B": value = (modifier === "O" ? locale?.alt_mon?.[fields.month - 1] : undefined)
          ?? locale?.mon[fields.month - 1] ?? monthNames[fields.month - 1]!; break;
        case "c": value = locale ? expand(modifier === "E" && locale.era_d_t_fmt || locale.d_t_fmt, token) : `${weekdayNames[getWeekday()]!.slice(0, 3)} ${monthNames[fields.month - 1]!.slice(0, 3)} ${number(fields.day, 2, " ")} ${getTime()} ${fields.year}`; break;
        case "C":
          value = yearFormat === "strftime" ? String(Math.floor(fields.year / 100))
            : `${fields.year < 0 ? "-" : ""}${Math.floor(Math.abs(fields.year) / 100)}`;
          defaultWidth = yearFormat === "strftime" ? 1 : 2; break;
        case "d": case "e": value = String(fields.day); defaultWidth = 2; if (code === "e") defaultPadding = " "; break;
        case "D": value = `${number(fields.month)}/${number(fields.day)}/${number(shortYear, 2, padding ?? "0")}`; break;
        case "x": value = locale ? expand(modifier === "E" && locale.era_d_fmt || locale.d_fmt, token) : `${number(fields.month)}/${number(fields.day)}/${number((fields.year % 100 + 100) % 100)}`; break;
        case "F": {
          if (yearFormat === "strftime") { value = `${fields.year}-${number(fields.month)}-${number(fields.day)}`; break; }
          const yearWidth = width === undefined && padding === undefined ? 4 : Math.max(0, (width ?? 0) - 6);
          const sign = fields.year >= 0 && ((plus && (fields.year > 9999 || yearWidth > 4))
            || (fields.year > 9999 && width === undefined && padding === undefined)) ? "+" : "";
          const yearLength = padding === "" ? String(fields.year).length : Math.max(sign.length + String(fields.year).length, yearWidth);
          checkSize(size + yearLength + 7, limits.maxOutputBytes, "output");
          token?.reserve(2 * (yearLength * 3 + 6));
          const year = padding === "" ? String(fields.year) : number(fields.year, Math.max(0, yearWidth - sign.length), padding ?? "0");
          append(`${sign}${year}-${number(fields.month)}-${number(fields.day)}`); continue;
        }
        case "g": {
          // GNU takes tm_year's signed remainder before adjusting the ISO year.
          const year = ((fields.year - 1900) % 100 + getIsoYear() - fields.year) % 100;
          value = String(yearFormat === "strftime" ? (getIsoYear() % 100 + 100) % 100
            : year < 0 ? getIsoYear() < 0 ? -year : year + 100 : year);
          defaultWidth = 2; break;
        }
        case "G": value = String(getIsoYear()); defaultWidth = yearFormat === "strftime" ? 1 : 4; break;
        case "H": case "k": value = String(fields.hour); defaultWidth = 2; if (code === "k") defaultPadding = " "; break;
        case "I": case "l": value = String(getHour12()); defaultWidth = 2; if (code === "l") defaultPadding = " "; break;
        case "j": value = String(getOrdinal()); defaultWidth = 3; break;
        case "m": value = String(fields.month); defaultWidth = 2; break;
        case "M": value = String(fields.minute); defaultWidth = 2; break;
        case "n": value = "\n"; break;
        case "N": {
          // GNU date rewrites only this exact token using clock resolution.
          if (offset === next + 3 && at(next + 1) === "-") {
            // A whole-second resolution rewrites to %0N, whose default is nine digits.
            const precision = 9 - Math.floor(Math.log10(clockResolutionNanoseconds));
            append(getNano().slice(0, precision || 9)); continue;
          }
          const precision = width ?? 9;
          const digits = getNano().slice(0, precision).replace(/0+$/, "") || "0";
          const length = padding === "" ? digits.length : precision;
          checkSize(size + length + 1, limits.maxOutputBytes, "output");
          token?.reserve(length * 2);
          append(padding === "" ? digits : digits.padEnd(precision, padding ?? "0")); continue;
        }
        case "p": value = getMeridian(); break;
        case "P": value = getMeridian().toLowerCase(); break;
        case "q": value = String(Math.ceil(fields.month / 3)); defaultWidth = 1; break;
        case "r": value = locale ? expand(locale.t_fmt_ampm || "%I:%M:%S %p", token) : `${number(getHour12())}:${number(fields.minute)}:${number(fields.second)} ${getMeridian()}`; break;
        case "R": value = `${number(fields.hour)}:${number(fields.minute)}`; break;
        case "s": value = floorDivide(instant, nanosecondsPerSecond).toString(); defaultWidth = 1; break;
        case "S": value = String(fields.second); defaultWidth = 2; break;
        case "t": value = "\t"; break;
        case "T": value = getTime(); break;
        case "X": value = locale ? expand(modifier === "E" && locale.era_t_fmt || locale.t_fmt, token) : getTime(); break;
        case "u": value = String(getWeekday() || 7); defaultWidth = 1; break;
        case "U": value = String(Math.floor((getOrdinal() - 1 + 7 - getWeekday()) / 7)); defaultWidth = 2; break;
        case "V": value = String(getIsoWeek()); defaultWidth = 2; break;
        case "w": value = String(getWeekday()); defaultWidth = 1; break;
        case "W": value = String(Math.floor((getOrdinal() - 1 + 7 - (getWeekday() + 6) % 7) / 7)); defaultWidth = 2; break;
        case "y": value = String(shortYear); defaultWidth = 2; break;
        case "Y": value = String(fields.year); defaultWidth = yearFormat === "strftime" ? 1 : 4; break;
        case "z": { const offset = offsetText(fields.offset, colons, unknownZone); value = offset.value; defaultWidth = offset.width; break; }
        case "Z": value = unknownZone ? "" : fields.zone; break;
        default: {
          // Unknown conversions are literal bytes. Apply ASCII case and padding
          // without decoding them or interpreting an uppercased code again.
          const fill = padding ?? " ";
          const count = fill ? Math.max(0, (width ?? 0) - (offset - next)) : 0;
          const bytes = offset - next - 1 + (typeof format === "string" ? utf8ByteLength(code) : 1);
          checkSize(size + bytes + count + 1, limits.maxOutputBytes, "output");
          if (count) { token?.reserve(count * 2); append(fill.repeat(count)); }
          if (upper && code >= "a" && code <= "z") {
            literal(next, offset - 1);
            append(code.toUpperCase());
          } else literal(next, offset);
          continue;
        }
      }
      if (modifier === "E" && era) {
        if (code === "C") { value = era.name; defaultWidth = 0; }
        else if (code === "y") value = String(era.year);
        else if (code === "Y") { value = expand(era.format, token); defaultWidth = 0; }
      }
      if (modifier === "O" && !"bBh".includes(code) && locale?.alt_digits?.[Number(value)]) {
        value = locale.alt_digits[Number(value)]!;
        defaultWidth = 0;
      }
      if (code === "P" || (swap && "pZ".includes(code))) value = value.toLowerCase();
      else if (upper || (swap && "aAbBh".includes(code))) value = value.toUpperCase();
      if (plus && defaultWidth && "CGY".includes(code) && !value.startsWith("-")
        && ((width ?? defaultWidth) > defaultWidth || value.length > defaultWidth)) value = "+" + value;
      const fill = padding ?? (defaultWidth || code === "z" ? defaultPadding : " ");
      // GNU preserves modified percent directives and pads before the final %.
      const minimum = width === undefined ? defaultWidth : width + (code === "%" ? 1 : 0);
      checkSize(size + utf8ByteLength(value) + (fill ? Math.max(0, minimum - value.length) : 0) + 1, limits.maxOutputBytes, "output");
      if (fill && minimum > value.length) {
        token?.reserve(minimum * 2 * 3);
        value = /^[+-]/.test(value) && fill === "0" && !(code === "F" && yearFormat === "strftime")
          ? `${value[0]}${value.slice(1).padStart(minimum - 1, fill)}` : value.padStart(minimum, fill);
      }
      append(value);
    }
    temporary?.reserve(2 + 8);
    pieces.push("\n");
    const releaseResult = memory?.reserve(typeof format === "string" ? (units + 1) * 2 : size + 1);
    try {
      if (typeof format === "string") return pieces.join("");
      const output = new Uint8Array(size + 1);
      const encoder = new TextEncoder();
      let offset = 0;
      for (const piece of pieces) {
        checkBudget?.();
        if (typeof piece === "string") offset += encoder.encodeInto(piece, output.subarray(offset)).written;
        else { output.set(piece, offset); offset += piece.length; }
      }
      return output;
    }
    catch (error) { releaseResult?.(); throw error; }
  }
}
