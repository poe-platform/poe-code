import type { CommandContext } from "safe-bash-contracts";
import { dateEra, dateLocale } from "./locale.js";
import { utf8ByteLength } from "safe-bash-byte-engine";
import { checkSize, CommandFailure, type TimeEnvLimits } from "./shared.js";
import { floorDivide, monthNames, nanosecondsPerSecond, TimeZone, utcMilliseconds, weekdayNames } from "./calendar.js";

/** Keeps returned date strings admitted until their consumer has finished. */
export class DateFormatMemory {
  private readonly releases = new Set<() => void>();

  constructor(readonly budget: CommandContext["memoryBudget"]) {}

  reserve(bytes: number): () => void {
    const release = this.budget?.reserve(bytes);
    if (release) this.releases.add(release);
    return () => {
      if (release && this.releases.delete(release)) release();
    };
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

export function formatDate(format: string | undefined, instant: bigint, zone: TimeZone, limits: TimeEnvLimits, localeName = "C", clockResolutionNanoseconds = 1_000_000, checkBudget?: () => void): string {
  checkBudget?.();
  const fields = zone.fields(instant);
  const unknownZone = fields.offset === 0 && fields.zone.startsWith("-");
  const locale = dateLocale(localeName);
  format ??= locale?.date_fmt ?? "%a %b %e %T %Z %Y";
  const era = dateEra(locale, fields.year, fields.month, fields.day);
  const expand = (pattern: string): string => formatDate(pattern, instant, zone, limits, localeName, clockResolutionNanoseconds, checkBudget).slice(0, -1);
  // Gregorian weekdays repeat every 400 years. Keep helper dates inside the
  // Date range even when the actual year starts or ends outside that range.
  const calendarYear = 2000 + (fields.year % 400 + 400) % 400;
  const midnight = utcMilliseconds({ ...fields, year: calendarYear, hour: 0, minute: 0, second: 0 });
  const weekday = new Date(midnight).getUTCDay();
  const ordinal = Math.floor((midnight - utcMilliseconds({ ...fields, year: calendarYear, month: 1, day: 1, hour: 0, minute: 0, second: 0 })) / 86400000) + 1;
  const thursday = new Date(midnight + (3 - (weekday + 6) % 7) * 86400000);
  const isoYear = fields.year + thursday.getUTCFullYear() - calendarYear;
  const isoWeek = 1 + Math.floor((thursday.getTime() - utcMilliseconds({ year: thursday.getUTCFullYear(), month: 1, day: 1, hour: 0, minute: 0, second: 0 })) / 604800000);
  const nano = (instant - floorDivide(instant, nanosecondsPerSecond) * nanosecondsPerSecond).toString().padStart(9, "0");
  const number = (value: number, width = 2, padding = "0"): string => value < 0 && padding === "0" ? `-${Math.abs(value).toString().padStart(Math.max(0, width - 1), padding)}` : value.toString().padStart(width, padding);
  const time = `${number(fields.hour)}:${number(fields.minute)}:${number(fields.second)}`;
  const hour12 = fields.hour % 12 || 12;
  const meridian = locale?.am_pm[fields.hour < 12 ? 0 : 1] ?? (fields.hour < 12 ? "AM" : "PM");
  const pieces: string[] = [];
  let size = 0;
  const append = (value: string): void => {
    size += utf8ByteLength(value);
    checkSize(size + 1, limits.maxOutputBytes, "output");
    pieces.push(value);
  };
  for (let offset = 0; offset < format.length;) {
    checkBudget?.();
    const next = format.indexOf("%", offset);
    if (next < 0) { append(format.slice(offset)); break; }
    append(format.slice(offset, next));
    offset = next + 1;
    let padding: string | undefined, plus = false, upper = false, swap = false;
    while (offset < format.length && "-_0+^#".includes(format[offset]!)) {
      checkBudget?.();
      const flag = format[offset++]!;
      if (flag === "^") upper = true;
      else if (flag === "#") swap = true;
      else {
        padding = flag === "-" ? "" : flag === "_" ? " " : "0";
        plus = flag === "+";
      }
    }
    let widthText = "";
    while (offset < format.length && /[0-9]/.test(format[offset]!)) { checkBudget?.(); widthText += format[offset++]; }
    const width = widthText ? Number(widthText) : undefined;
    if (width !== undefined) checkSize(width, limits.maxFormatWidth, "format width");
    let colons = 0;
    while (format[offset] === ":") { checkBudget?.(); colons++; offset++; }
    const modifier = format[offset] === "E" || format[offset] === "O" ? format[offset++] : undefined;
    const code = format[offset++];
    if (!code) { append(format.slice(next)); break; }
    if (colons > 3 || (colons && code !== "z")) throw new CommandFailure("unsupported date format directive");
    if (code !== "%" && modifier && !(modifier === "E" ? "cCxXyY" : "CdeHImMpSuUVwWy").includes(code)) throw new CommandFailure(`unsupported date format modifier: %${modifier}${code}`);
    let value: string, defaultWidth = 0, defaultPadding = "0";
    switch (code) {
      case "%": value = offset === next + 2 ? "%" : format.slice(next, offset); break;
      case "a": value = (locale?.abday[weekday] ?? weekdayNames[weekday]!.slice(0, 3)); break;
      case "A": value = locale?.day[weekday] ?? weekdayNames[weekday]!; break;
      case "b": case "h": value = locale?.abmon[fields.month - 1] ?? monthNames[fields.month - 1]!.slice(0, 3); break;
      case "B": value = locale?.mon[fields.month - 1] ?? monthNames[fields.month - 1]!; break;
      case "c": value = locale ? expand(modifier === "E" && locale.era_d_t_fmt || locale.d_t_fmt) : `${weekdayNames[weekday]!.slice(0, 3)} ${monthNames[fields.month - 1]!.slice(0, 3)} ${number(fields.day, 2, " ")} ${time} ${number(fields.year, 4)}`; break;
      case "C": value = `${fields.year < 0 ? "-" : ""}${Math.floor(Math.abs(fields.year) / 100)}`; defaultWidth = 2; break;
      case "d": case "e": value = String(fields.day); defaultWidth = 2; if (code === "e") defaultPadding = " "; break;
      case "D": value = `${number(fields.month)}/${number(fields.day)}/${number(Math.abs(fields.year % 100), 2, padding ?? "0")}`; break;
      case "x": value = locale ? expand(modifier === "E" && locale.era_d_fmt || locale.d_fmt) : `${number(fields.month)}/${number(fields.day)}/${number(Math.abs(fields.year % 100))}`; break;
      case "F": {
        const yearWidth = width === undefined && padding === undefined ? 4 : Math.max(0, (width ?? 0) - 6);
        const sign = fields.year >= 0 && ((plus && (fields.year > 9999 || yearWidth > 4))
          || (fields.year > 9999 && width === undefined && padding === undefined)) ? "+" : "";
        const yearLength = padding === "" ? String(fields.year).length : Math.max(sign.length + String(fields.year).length, yearWidth);
        checkSize(size + yearLength + 7, limits.maxOutputBytes, "output");
        const year = padding === "" ? String(fields.year) : number(fields.year, Math.max(0, yearWidth - sign.length), padding ?? "0");
        append(`${sign}${year}-${number(fields.month)}-${number(fields.day)}`); continue;
      }
      case "g": value = String(Math.abs(isoYear % 100)); defaultWidth = 2; break;
      case "G": value = String(isoYear); defaultWidth = 4; break;
      case "H": case "k": value = String(fields.hour); defaultWidth = 2; if (code === "k") defaultPadding = " "; break;
      case "I": case "l": value = String(hour12); defaultWidth = 2; if (code === "l") defaultPadding = " "; break;
      case "j": value = String(ordinal); defaultWidth = 3; break;
      case "m": value = String(fields.month); defaultWidth = 2; break;
      case "M": value = String(fields.minute); defaultWidth = 2; break;
      case "n": value = "\n"; break;
      case "N": {
        // GNU date rewrites only this exact token using clock resolution.
        if (format.slice(next, offset) === "%-N") {
          // A whole-second resolution rewrites to %0N, whose default is nine digits.
          const precision = 9 - Math.floor(Math.log10(clockResolutionNanoseconds));
          append(nano.slice(0, precision || 9)); continue;
        }
        const precision = width ?? 9;
        const digits = nano.slice(0, precision).replace(/0+$/, "") || "0";
        const length = padding === "" ? digits.length : precision;
        checkSize(size + length + 1, limits.maxOutputBytes, "output");
        append(padding === "" ? digits : digits.padEnd(precision, padding ?? "0")); continue;
      }
      case "p": value = meridian; break;
      case "P": value = meridian.toLowerCase(); break;
      case "q": value = String(Math.ceil(fields.month / 3)); defaultWidth = 1; break;
      case "r": value = locale ? expand(locale.t_fmt_ampm || "%I:%M:%S %p") : `${number(hour12)}:${number(fields.minute)}:${number(fields.second)} ${meridian}`; break;
      case "R": value = `${number(fields.hour)}:${number(fields.minute)}`; break;
      case "s": value = floorDivide(instant, nanosecondsPerSecond).toString(); defaultWidth = 1; break;
      case "S": value = String(fields.second); defaultWidth = 2; break;
      case "t": value = "\t"; break;
      case "T": value = time; break;
      case "X": value = locale ? expand(modifier === "E" && locale.era_t_fmt || locale.t_fmt) : time; break;
      case "u": value = String(weekday || 7); defaultWidth = 1; break;
      case "U": value = String(Math.floor((ordinal - 1 + 7 - weekday) / 7)); defaultWidth = 2; break;
      case "V": value = String(isoWeek); defaultWidth = 2; break;
      case "w": value = String(weekday); defaultWidth = 1; break;
      case "W": value = String(Math.floor((ordinal - 1 + 7 - (weekday + 6) % 7) / 7)); defaultWidth = 2; break;
      case "y": value = String(Math.abs(fields.year % 100)); defaultWidth = 2; break;
      case "Y": value = String(fields.year); defaultWidth = 4; break;
      case "z": { const offset = offsetText(fields.offset, colons, unknownZone); value = offset.value; defaultWidth = offset.width; break; }
      case "Z": value = unknownZone ? "" : fields.zone; break;
      default: append(format.slice(next, offset)); continue;
    }
    if (modifier === "E" && era) {
      if (code === "C") { value = era.name; defaultWidth = 0; }
      else if (code === "y") value = String(era.year);
      else if (code === "Y") { value = expand(era.format); defaultWidth = 0; }
    }
    if (modifier === "O" && locale?.alt_digits?.[Number(value)]) {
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
    if (fill && minimum > value.length) value = /^[+-]/.test(value) && fill === "0"
      ? `${value[0]}${value.slice(1).padStart(minimum - 1, fill)}` : value.padStart(minimum, fill);
    append(value);
  }
  return pieces.join("") + "\n";
}
