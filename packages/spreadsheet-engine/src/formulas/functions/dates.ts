import { timezonePeriod } from "./timezones.js";
import { SsconvertError } from "../../contracts.js";
import { error, numericResult } from "../values.js";
import { asBoolean, collect, numberArg, scalarArg, textArg } from "./common.js";
import { matchNumber } from "./text.js";
import { fakeFloor } from "./floating-point.js";
import type { FunctionHost, FunctionImplementation } from "./types.js";

const DAY = 86400000;
/** Gregorian arithmetic is UTC-only; local time enters solely through the injected clock. */
export function gregorian(year: number, month: number, day: number): Date {
  const date = new Date(0); date.setUTCFullYear(year, month - 1, day); date.setUTCHours(0, 0, 0, 0); return date;
}
export function serialDate(serial: number, host: Pick<FunctionHost, "book" | "dialect">): Date | undefined {
  if (!Number.isFinite(serial) || serial < -2147483648 || serial >= 2147483647) return undefined;
  const day = Math.floor(serial + 0.5 / 86400), mac = host.book.dateSystem === "1904";
  if (!mac && host.dialect !== "calc" && day === 60) return undefined;
  const date = new Date((day - (mac ? 24107 : host.dialect !== "calc" && day < 60 ? 25568 : 25569)) * DAY);
  return date.getUTCFullYear() >= 1 && date.getUTCFullYear() <= 65535 ? date : undefined;
}
export function dateSerial(date: Date | number, host: Pick<FunctionHost, "book" | "dialect">): number {
  const time = typeof date === "number" ? date : date.getTime();
  const whole = Math.floor(time / DAY) * DAY;
  const raw = whole / DAY;
  return raw + (host.book.dateSystem === "1904" ? 24107 : host.dialect !== "calc" && raw < -25508 ? 25568 : 25569) + (time - whole) / DAY;
}
export function shiftMonths(date: Date, months: number, eom = false): Date {
  const shifted = gregorian(date.getUTCFullYear(), date.getUTCMonth() + 1 + months, 1);
  const last = gregorian(shifted.getUTCFullYear(), shifted.getUTCMonth() + 2, 0).getUTCDate();
  shifted.setUTCDate(eom ? last : Math.min(last, date.getUTCDate())); return shifted;
}
export function leapYear(year: number): boolean { return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0); }
export function dayCount(from: Date, to: Date, basis: number): number {
  if (from > to) return -dayCount(to, from, basis);
  if ([1, 2, 3].includes(basis)) return (to.getTime() - from.getTime()) / DAY;
  let d1 = from.getUTCDate(), d2 = to.getUTCDate();
  const m1 = from.getUTCMonth() + 1; let m2 = to.getUTCMonth() + 1;
  if (basis === 4) { d1 = Math.min(d1, 30); d2 = Math.min(d2, 30); }
  else if (basis === 5) {
    if (d1 === 31) d1 = 30;
    if (d2 === 31) { d2 = 1; m2++; }
  }
  else if (basis === 6) {
    if (m1 === 2 && d1 === gregorian(from.getUTCFullYear(), 3, 0).getUTCDate()) d1 = 30;
    if (m2 === 2 && d2 === gregorian(to.getUTCFullYear(), 3, 0).getUTCDate()) d2 = 30;
    if (d2 === 31 && d1 >= 30) d2 = 30;
    if (d1 === 31) d1 = 30;
  }
  else {
    if (d1 === 31) d1 = 30;
    if (d2 === 31 && d1 === 30) d2 = 30;
    if (m1 === 2 && d1 === gregorian(from.getUTCFullYear(), 3, 0).getUTCDate()) {
      if (m2 === 2 && d2 === gregorian(to.getUTCFullYear(), 3, 0).getUTCDate()) d2 = 30;
      d1 = 30;
    }
  }
  return (to.getUTCFullYear() - from.getUTCFullYear()) * 360 + (m2 - m1) * 30 + d2 - d1;
}
export function yearFraction(from: Date, to: Date, basis: number): number {
  if (from > to) return yearFraction(to, from, basis);
  const days = dayCount(from, to, basis);
  if (basis !== 1) return days / (basis === 3 ? 365 : [0, 2, 4].includes(basis) ? 360 : -1);
  return days / actualYearLength(from, to);
}
function actualYearLength(from: Date, to: Date): number {
  const y1 = from.getUTCFullYear(), y2 = to.getUTCFullYear();
  let denominator: number;
  if (to > shiftMonths(from, 12)) denominator = (gregorian(y2 + 1, 1, 1).getTime() - gregorian(y1, 1, 1).getTime()) / DAY / (y2 + 1 - y1);
  else denominator = 365 + Number(leapYear(y1) && from.getUTCMonth() < 2 || leapYear(y2) && (to.getUTCMonth() > 1 || to.getUTCMonth() === 1 && to.getUTCDate() >= 29));
  return denominator;
}
interface LocalDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly time: number;
}
export function localNow(host: FunctionHost): LocalDate {
  if (!host.context.clock) throw new SsconvertError("capability-denied", "ssconvert time functions require an explicit clock");
  const now = host.context.clock.now(); host.tick();
  if (!Number.isFinite(now) || Math.abs(now) > 8640000000000000)
    throw new SsconvertError("invalid-request", "Invalid ssconvert clock result");
  return zonedDate(now, host);
}
function zonedDate(now: number, host: FunctionHost): LocalDate {
  const instant = new Date(now);
  if (host.context.environment.timezone === "UTC") return {
    year: instant.getUTCFullYear(), month: instant.getUTCMonth() + 1, day: instant.getUTCDate(), time: instant.getTime()
  };
  const offset = timezonePeriod(host.context.environment.timezone, instant.getTime(), host.tick)?.[0];
  if (offset !== undefined) {
    const era = Math.floor(instant.getUTCFullYear() / 400);
    const local = gregorian(instant.getUTCFullYear() - era * 400, instant.getUTCMonth() + 1, instant.getUTCDate());
    local.setUTCHours(instant.getUTCHours(), instant.getUTCMinutes(), instant.getUTCSeconds(), instant.getUTCMilliseconds());
    local.setTime(local.getTime() + offset * 1000);
    return { year: local.getUTCFullYear() + era * 400, month: local.getUTCMonth() + 1,
      day: local.getUTCDate(), time: instant.getTime() + offset * 1000 };
  }
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", { timeZone: host.context.environment.timezone, era: "short", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23" }).formatToParts(now);
  } catch { throw new SsconvertError("invalid-request", "Invalid ssconvert timezone"); }
  const part = (type: string) => Number(parts.find(item => item.type === type)?.value);
  // Intl uses era years; JavaScript dates use astronomical years (1 BC is year 0).
  const year = parts.find(item => item.type === "era")?.value === "BC" ? 1 - part("year") : part("year");
  const month = part("month"), day = part("day");
  // Local wall time may lie outside Date's instant range. Gregorian calendars
  // repeat every 400 years (146097 days), so only materialize the in-range era.
  const era = Math.floor(year / 400);
  const whole = gregorian(year - era * 400, month, day).getTime() + era * 146097 * DAY;
  const time = whole + ((part("hour") * 60 + part("minute")) * 60 + part("second")) * 1000 + instant.getUTCMilliseconds();
  return { year, month, day, time };
}
function isoWeekDate(serial: number, host: Pick<FunctionHost, "book" | "dialect">): Date | undefined {
  // Excel's 1900 weekdays include February 29, so serials 0..60 use
  // the continuous weekday calendar starting on Saturday, December 30.
  const day = Math.floor(serial + 0.5 / 86400);
  return host.book.dateSystem !== "1904" && day >= 0 && day <= 60
    ? new Date((day - 25569) * DAY) : serialDate(serial, host);
}
function isoWeek(date: Date): number {
  const thursday = new Date(date); thursday.setUTCDate(date.getUTCDate() + 3 - (date.getUTCDay() + 6) % 7);
  return 1 + Math.floor((thursday.getTime() - gregorian(thursday.getUTCFullYear(), 1, 1).getTime()) / DAY / 7);
}
export const dateFunctions: Readonly<Record<string, FunctionImplementation>> = {
  DATE: (a, h) => {
    let year = numberArg(a, 0, h); const month = Math.floor(numberArg(a, 1, h)); let day = Math.floor(numberArg(a, 2, h));
    if (year < 0 || year >= 10000 || Math.abs(month) > 120000) return error("#NUM!");
    if (year < 1900) year += 1900;
    if (day < -32768 || day >= 32768) day = 32767;
    const date = gregorian(Math.trunc(year), month, 1);
    // Count days in the workbook calendar so rollover includes Excel's fictitious 1900-02-29.
    const serial = dateSerial(date, h) + day - 1;
    return serial < dateSerial(Date.UTC(1899, 11, 31), h) || serial >= dateSerial(Date.UTC(10000, 0, 1), h)
      ? error("#NUM!") : numericResult(serial);
  },
  DATEVALUE: (a, h) => {
    const value = scalarArg(a, 0, h);
    if (value.kind === "error") return value;
    if (value.kind !== "string") return error("#VALUE!");
    const matched = matchNumber(value.value, h);
    if (matched === undefined) return error("#VALUE!");
    const n = Number(matched);
    return numericResult(n >= 2147483647 || n < -2147483648 ? 2147483647 : Math.floor(n + 0.5 / 86400));
  },
  TIMEVALUE: (a, h) => {
    const value = scalarArg(a, 0, h);
    if (value.kind === "error") return value;
    if (value.kind !== "string") return error("#VALUE!");
    // Reject plain numbers and booleans before allowing date/time text parsing.
    if (matchNumber(value.value, h, undefined, undefined, false) !== undefined) return error("#VALUE!");
    const n = matchNumber(value.value, h);
    return typeof n === "number" ? numericResult(n - Math.trunc(n)) : error("#VALUE!");
  },
  TIME: (a, h) => {
    const hour = Math.trunc(numberArg(a, 0, h)), minute = Math.trunc(numberArg(a, 1, h)), second = Math.trunc(numberArg(a, 2, h));
    if (hour > 32767 || minute > 32767 || second > 32767) return error("#NUM!");
    const seconds = hour * 3600 + minute * 60 + second;
    return seconds < 0 ? error("#NUM!") : numericResult((seconds % 86400) / 86400);
  },
  "ODF.TIME": (a, h) => numericResult((numberArg(a, 0, h) * 3600 + numberArg(a, 1, h) * 60 + numberArg(a, 2, h)) / 86400),
  NOW: (_a, h) => numericResult(dateSerial(localNow(h).time, h)),
  TODAY: (_a, h) => numericResult(Math.floor(dateSerial(localNow(h).time, h))),
  UNIX2DATE: (a, h) => {
    const n = numberArg(a, 0, h), whole = Math.trunc(n);
    if (!Number.isFinite(n) || Math.abs(n) > 8640000000000) return error("#VALUE!");
    return numericResult(dateSerial(zonedDate(whole * 1000, h).time, h) + (n - whole) / 86400);
  },
  DATE2UNIX: (a, h) => {
    const n = numberArg(a, 0, h), d = serialDate(Math.trunc(n), h);
    if (!d) return error("#VALUE!");
    const wall = d.getTime(); let epoch = wall;
    for (let i = 0; i < 4; i++) {
      h.tick(); const difference = wall - zonedDate(epoch, h).time;
      if (!difference) break;
      epoch += difference;
    }
    const seconds = (n - Math.trunc(n)) * 86400;
    if (epoch / 1000 === -1) return error("#VALUE!");
    const unix = epoch / 1000 + Math.sign(seconds) * fakeFloor(Math.abs(seconds) + .5);
    // value_new_int(int) narrows the double; captured GCC ARM64 saturates overflow.
    return numericResult(Math.max(-2147483648, Math.min(2147483647, Math.trunc(unix))));
  },
  ...Object.fromEntries(["YEAR", "MONTH", "DAY"].map(name => [name, ((a, h) => {
    const serial = Math.floor(numberArg(a, 0, h));
    if (serial < 0 && h.dialect !== "calc") return error("#NUM!");
    // Excel's January 0 and fictitious leap day have no Gregorian Date.
    if (h.dialect !== "calc" && h.book.dateSystem !== "1904" && (serial === 0 || serial === 60))
      return numericResult(name === "YEAR" ? 1900 : name === "MONTH" ? (serial === 0 ? 1 : 2) : (serial === 0 ? 0 : 29));
    const date = serialDate(serial, h);
    return date ? numericResult(name === "YEAR" ? date.getUTCFullYear() : name === "MONTH" ? date.getUTCMonth() + 1 : date.getUTCDate()) : error("#NUM!");
  }) satisfies FunctionImplementation])),
  ...Object.fromEntries(["HOUR", "MINUTE", "SECOND"].map(name => [name, ((a, h) => {
    const n = numberArg(a, 0, h);
    if (n < 0 || n >= 2147483647) return error("#NUM!");
    const seconds = Math.round((n - Math.floor(n)) * 86400) % 86400;
    return numericResult(name === "HOUR" ? Math.floor(seconds / 3600) : name === "MINUTE" ? Math.floor(seconds / 60) % 60 : seconds % 60);
  }) satisfies FunctionImplementation])),
  ...Object.fromEntries(["EDATE", "EXCEL.EDATE", "EOMONTH"].map(name => [name, ((a, h) => {
    const eom = name === "EOMONTH";
    if (scalarArg(a, 0, h).kind === "boolean" || scalarArg(a, 1, h).kind === "boolean")
      return error("#VALUE!");
    const n = numberArg(a, 0, h), months = numberArg(a, 1, h);
    const phantom = name === "EXCEL.EDATE" && h.dialect !== "calc" && h.book.dateSystem !== "1904" && Math.trunc(n) === 60;
    // Carry Excel's February 29 from a real January 29, shifting one extra month.
    // This retains day 29 until shiftMonths clamps it to the target month's length.
    const date = phantom ? gregorian(1900, 1, 29) : serialDate(n, h);
    if (!date) return error(!eom ? "#NUM!" : "#VALUE!");
    if (!eom && n < 0 || Math.abs(months) > 1073741823) return error("#NUM!");
    // EOMONTH treats Excel serial zero as January 0, not Gregorian December 31.
    if (eom && n === 0 && h.dialect !== "calc" && h.book.dateSystem !== "1904") date.setUTCFullYear(1900, 0, 1);
    const shifted = shiftMonths(date, Math.trunc(months) + (phantom ? 1 : 0), eom);
    const serial = dateSerial(shifted, h);
    // EDATE permits serial zero, represented by Gregorian December 31, 1899.
    if (!eom && serial === 0) return numericResult(0);
    return shifted.getUTCFullYear() < 1900 || shifted.getUTCFullYear() > 9999 ? error("#NUM!") : numericResult(serial);
  }) satisfies FunctionImplementation])),
  WEEKDAY: (a, h) => {
    const serial = numberArg(a, 0, h);
    if (serial < 0 && h.dialect !== "calc") return error("#NUM!");
    const day = Math.floor(serial), mac = h.book.dateSystem === "1904", method = Math.trunc(numberArg(a, 1, h, 1));
    if ((!serialDate(day, h) && (mac || day !== 60)) || ![1, 2, 3, 11, 12, 13, 14, 15, 16, 17].includes(method)) return error("#NUM!");
    const start = method === 1 || method === 17 ? 0 : method <= 3 ? 1 : method - 10;
    // Excel counts serial 60 as a leap day; serial 0 is Saturday (1900) or Friday (1904).
    return numericResult(((day - start + (mac ? 5 : 6)) % 7 + 7) % 7 + (method === 3 ? 0 : 1));
  },
  ISOWEEKNUM: (a, h) => {
    const serial = numberArg(a, 0, h);
    if (serial < 0 && h.dialect !== "calc") return error("#NUM!");
    const date = isoWeekDate(serial, h);
    return date ? numericResult(isoWeek(date)) : error("#VALUE!");
  },
  ISOYEAR: (a, h) => {
    const date = serialDate(numberArg(a, 0, h), h);
    if (!date) return error("#VALUE!");
    const week = isoWeek(date), month = date.getUTCMonth();
    return numericResult(date.getUTCFullYear() + (week >= 52 && month === 0 ? -1 : week === 1 && month === 11 ? 1 : 0));
  },
  WEEKNUM: (a, h) => {
    if (scalarArg(a, 0, h).kind === "boolean") return error("#VALUE!");
    const serial = numberArg(a, 0, h);
    if (serial < 0 && h.dialect !== "calc") return error("#NUM!");
    // Retain method errors until the date's Boolean and negative checks have run.
    const value = scalarArg(a, 1, h);
    if (value.kind === "error") return value;
    if (value.kind === "boolean") return error("#VALUE!");
    const method = Math.floor(value.kind === "string"
      ? Number(matchNumber(value.value, h) ?? NaN) : numberArg(a, 1, h, 1));
    const start = method === 1 || method === 17 ? 0 : method === 2 ? 1 : method - 10;
    const day = Math.floor(serial);
    if (h.dialect !== "calc" && h.book.dateSystem !== "1904" && day <= 366 && [1, 2, 11, 12, 13, 14, 15, 16, 17].includes(method)) {
      // Excel's first year starts on Sunday at serial 1 and includes serial 60.
      // Serial zero belongs to this year as January day zero.
      return numericResult(1 + Math.floor((day - 1 + (7 - start) % 7) / 7));
    }
    const date = serialDate(day, h);
    if (Number.isNaN(method)) return error("#VALUE!");
    if (method === 21 || method === 150) {
      const isoDate = isoWeekDate(serial, h);
      return isoDate ? numericResult(isoWeek(isoDate)) : error("#VALUE!");
    }
    if (!date) return error("#VALUE!");
    if (![1, 2, 11, 12, 13, 14, 15, 16, 17, 21, 150].includes(method)) return error("#NUM!");
    const first = gregorian(date.getUTCFullYear(), 1, 1), offset = (first.getUTCDay() - start + 7) % 7;
    return numericResult(1 + Math.floor(((date.getTime() - first.getTime()) / DAY + offset) / 7));
  },
  DAYS: (a, h) => {
    const end = numberArg(a, 0, h), start = numberArg(a, 1, h), limit = dateSerial(gregorian(10000, 1, 1), h);
    if (start < 0 || end < 0 || start >= limit || end >= limit) return error("#NUM!");
    const to = Math.floor(end), from = Math.floor(start);
    // Excel counts serial 60 even though it has no Gregorian date.
    if (to !== 60 && !serialDate(to, h) || from !== 60 && !serialDate(from, h)) return error("#VALUE!");
    return numericResult(to - from);
  },
  ...Object.fromEntries(["DAYS360", "EXCEL.DAYS360"].map(name => [name, ((a, h) => {
    const start = numberArg(a, 0, h), end = numberArg(a, 1, h);
    const value = scalarArg(a, 2, h);
    if (value.kind === "error") return value;
    const method = asBoolean(value);
    const limit = dateSerial(gregorian(10000, 1, 1), h);
    if (start < 0 || end < 0 || start >= limit || end >= limit) return error("#NUM!");
    const excelLeapDay = name === "EXCEL.DAYS360" && h.dialect !== "calc" && h.book.dateSystem !== "1904";
    const phantomStart = excelLeapDay && Math.floor(start + 0.5 / 86400) === 60;
    const phantomEnd = excelLeapDay && Math.floor(end + 0.5 / 86400) === 60;
    // Use February 28 for the Gregorian year/month only; retain the phantom day below.
    const from = serialDate(phantomStart ? 59 : start, h), to = serialDate(phantomEnd ? 59 : end, h);
    if (!from || !to || method === undefined) return error("#VALUE!");
    let d1 = phantomStart ? 29 : from.getUTCDate(), d2 = phantomEnd ? 29 : to.getUTCDate();
    const firstFebruaryEnd = phantomStart || from.getUTCMonth() === 1 && d1 === gregorian(from.getUTCFullYear(), 3, 0).getUTCDate();
    if (method) {
      d1 = Math.min(d1, 30); d2 = Math.min(d2, 30);
      // Retain the native numeric method 2, which adjusts both February ends.
      if (numberArg(a, 2, h) === 2) {
        if (firstFebruaryEnd) d1 = 30;
        if (phantomEnd || to.getUTCMonth() === 1 && d2 === gregorian(to.getUTCFullYear(), 3, 0).getUTCDate()) d2 = 30;
      }
    } else {
      // US DAYS360 preserves argument order and adjusts only the starting February end.
      // Serial zero is January day zero, equivalent to December 30 on a 360-day calendar.
      if (to.getUTCFullYear() === 1899) d2 = 30;
      if (d1 === 31 || firstFebruaryEnd) d1 = 30;
      if (d2 === 31 && d1 === 30) d2 = 30;
    }
    return numericResult((to.getUTCFullYear() - from.getUTCFullYear()) * 360 + (to.getUTCMonth() - from.getUTCMonth()) * 30 + d2 - d1);
  }) as FunctionImplementation])),
  ...Object.fromEntries(["YEARFRAC", "EXCEL.YEARFRAC"].map(name => [name, ((a, h) => {
    if (name === "EXCEL.YEARFRAC" && a.some(value => value?.kind === "boolean")) return error("#VALUE!");
    const from = serialDate(numberArg(a, 0, h), h), to = serialDate(numberArg(a, 1, h), h), rawBasis = numberArg(a, 2, h), basis = Math.trunc(rawBasis);
    if (!from || !to || rawBasis < 0 || basis > 4) return error("#NUM!");
    if (name === "EXCEL.YEARFRAC" && basis === 1) {
      // Excel counts serial 60 inside an interval, but uses Gregorian year lengths.
      const days = Math.abs(dateSerial(to, h) - dateSerial(from, h));
      return numericResult(days / (from > to ? actualYearLength(to, from) : actualYearLength(from, to)));
    }
    return numericResult(yearFraction(from, to, basis));
  }) satisfies FunctionImplementation])),
  ...Object.fromEntries(["DATEDIF", "EXCEL.DATEDIF"].map(name => [name, ((a, h) => {
    const n1 = Math.floor(numberArg(a, 0, h)), n2 = Math.floor(numberArg(a, 1, h));
    if (n1 > n2) return error("#NUM!");
    const from = serialDate(n1, h), to = serialDate(n2, h), unit = textArg(a, 2, h).toLowerCase();
    if (!from || !to) return error("#VALUE!");
    const months = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + to.getUTCMonth() - from.getUTCMonth() - Number(to.getUTCDate() < from.getUTCDate()), years = Math.floor(months / 12);
    if (unit === "d") return numericResult(dayCount(from, to, 1));
    if (unit === "m" || unit === "y" || unit === "ym") return numericResult(unit === "m" ? months : unit === "y" ? years : months % 12);
    if (unit !== "md" && unit !== "yd") return error(name === "EXCEL.DATEDIF" ? "#NUM!" : "#VALUE!");
    const adjusted = shiftMonths(from, unit === "md" ? months : years * 12), y1 = 2004 + (adjusted.getUTCFullYear() & 3), y2 = y1 + to.getUTCFullYear() - adjusted.getUTCFullYear();
    const start = gregorian(y1, adjusted.getUTCMonth() + 1, adjusted.getUTCDate()), end = gregorian(y2, to.getUTCMonth() + 1, to.getUTCDate());
    if (unit === "md") start.setUTCDate(start.getUTCDate() + from.getUTCDate() - adjusted.getUTCDate());
    return numericResult(dayCount(start, end, 1));
  }) as FunctionImplementation])),
  ...Object.fromEntries(["WORKDAY", "EXCEL.WORKDAY", "NETWORKDAYS", "EXCEL.NETWORKDAYS", "WORKDAY.INTL", "NETWORKDAYS.INTL"].map(name => [name, ((a, h) => {
    const international = name.endsWith(".INTL"), network = name.includes("NETWORKDAYS");
    const excelNetwork = network && name !== "NETWORKDAYS";
    const excelLeapDay = name !== "WORKDAY" && name !== "NETWORKDAYS" && h.dialect !== "calc" && h.book.dateSystem !== "1904";
    if (scalarArg(a, 0, h).kind === "boolean" || scalarArg(a, 1, h).kind === "boolean") return error("#VALUE!");
    const start = Math.floor(numberArg(a, 0, h) + (network || international ? 0 : 0.5 / 86400)), input = numberArg(a, 1, h);
    const end = Math.floor(input);
    if (network) {
      const lastDay = dateSerial(gregorian(9999, 12, 31), h);
      const firstDay = excelNetwork ? 0 : 1;
      if (start < firstDay || end < firstDay || start > lastDay || end > lastDay) return error("#NUM!");
    }
    if (!excelNetwork && ((!serialDate(start, h) && !(excelLeapDay && start === 60)) || network && !serialDate(end, h))) return error("#VALUE!");
    if (!network && Math.abs(input) > 1073741823) return error("#NUM!");
    const weekend: number[] = [];
    if (international) {
      const value = h.scalar(a[2] ?? { kind: "blank" });
      if (value.kind === "error") return value;
      if (value.kind === "string") {
        if (value.value.length !== 7 || Array.from(value.value).some(day => day !== "0" && day !== "1")) return error("#VALUE!");
        // Excel strings run Monday–Sunday; Date.getUTCDay() starts on Sunday.
        weekend.push(Number(value.value[6]), ...Array.from(value.value.slice(0, 6), Number));
      } else {
        const code = value.kind === "blank" ? 1 : Math.trunc(numberArg([value], 0, h));
        if (!(code >= 1 && code <= 7 || code >= 11 && code <= 17)) return error("#NUM!");
        const first = code <= 7 ? code - 1 : code - 11;
        for (let day = 0; day < 7; day++) weekend.push(Number(day === first || code <= 7 && day === (first + 6) % 7));
      }
    } else if (a[3]) for (const value of collect(a[3], h)) {
      if (value.kind === "blank") continue;
      if (value.kind === "error") return value;
      weekend.push(numberArg([value], 0, h));
    } else weekend.push(1, 0, 0, 0, 0, 0, 1);
    if (weekend.length !== 7 || weekend.some(Number.isNaN)) return error("#VALUE!");
    if (network) {
      if (weekend.every(n => n !== 0)) return numericResult(0);
    } else {
      if (weekend.every(n => n !== 0)) return Math.trunc(input) ? error("#VALUE!") : numericResult(start);
    }
    const holidays = new Set<number>();
    const holidayArg = a[international ? 3 : 2];
    if (holidayArg) for (const value of collect(holidayArg, h)) {
      if (network && value.kind === "boolean") return error("#VALUE!");
      if (value.kind === "blank" || value.kind === "boolean") continue;
      if (value.kind === "error") return value;
      const n = numberArg([value], 0, h), d = serialDate(Math.trunc(n), h);
      if (n < 0) return error(network ? "#NUM!" : "#VALUE!");
      if (!d && !(excelLeapDay && Math.trunc(n) === 60)) return error("#VALUE!");
      holidays.add(Math.trunc(n));
    }
    if (network) {
      // Native NETWORKDAYS uses Gregorian dates, skipping Excel's leap day.
      const calendarDay = (serial: number) => !excelNetwork && h.dialect !== "calc" && h.book.dateSystem !== "1904" && serial < 60 ? serial + 1 : serial;
      const first = calendarDay(Math.min(start, end)), last = calendarDay(Math.max(start, end));
      const weeks = Math.floor((last - first + 1) / 7);
      // Match WEEKDAY: serial 0 is Saturday in 1900 or Friday in 1904,
      // and Excel's fictitious leap day (60) participates in the count.
      const offset = h.book.dateSystem === "1904" ? 5 : 6;
      let result = weeks * weekend.filter(n => n === 0).length;
      for (let day = first + weeks * 7; day <= last; day++) { h.tick(); if (weekend[(day + offset) % 7] === 0) result++; }
      for (const holiday of holidays) { h.tick(); const day = calendarDay(holiday); if (day >= first && day <= last && weekend[(day + offset) % 7] === 0) result--; }
      return numericResult(start > end ? -result : result);
    }
    let remaining = Math.abs(Math.trunc(input)); const step = input < 0 ? -1 : 1;
    if (excelLeapDay) {
      // Count Excel serials directly: 60 is Wednesday, 1900-02-29.
      // Native WORKDAY and the 1904 calendar retain Gregorian arithmetic below.
      let day = start;
      const weekday = () => ((day + 6) % 7 + 7) % 7;
      if (remaining) while (weekend[weekday()] !== 0) { h.tick(); day -= step; }
      while (remaining) {
        h.tick(); day += step;
        if (weekend[weekday()] === 0 && !holidays.has(day)) remaining--;
      }
      return day < 0 || day > dateSerial(gregorian(9999, 12, 31), h) ? error("#NUM!") : numericResult(day);
    }
    const date = serialDate(start, h)!;
    const working = (d: Date) => weekend[d.getUTCDay()] === 0 && !holidays.has(dateSerial(d, h));
    // Excel accepts unchanged serial zero; native WORKDAY retains its Gregorian year bound.
    if (name !== "WORKDAY" && start === 0 && remaining === 0) return numericResult(0);
    if (weekend.every(n => n !== 0) && remaining) return error("#VALUE!");
    if (remaining) while (weekend[date.getUTCDay()] !== 0) { h.tick(); date.setUTCDate(date.getUTCDate() - step); }
    while (remaining) { h.tick(); date.setUTCDate(date.getUTCDate() + step); if (working(date)) remaining--; }
    return date.getUTCFullYear() < 1900 || date.getUTCFullYear() > 9999 ? error("#NUM!") : numericResult(dateSerial(date, h));
  }) satisfies FunctionImplementation]))
};
