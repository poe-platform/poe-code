import type moment from "moment-timezone";
import { zone } from "#iana-zone";
import { CommandFailure } from "./shared.js";

export const nanosecondsPerSecond = 1000000000n;
const maximumNanoseconds = 8640000000000000000000n;
export const monthNames = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;
export const weekdayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

export interface CalendarFields {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

export interface ZonedFields extends CalendarFields {
  readonly offset: number;
  readonly zone: string;
}

export function floorDivide(value: bigint, divisor: bigint): bigint {
  const quotient = value / divisor;
  return value < 0n && value % divisor !== 0n ? quotient - 1n : quotient;
}

export function boundedInstant(value: bigint): bigint {
  if (value < -maximumNanoseconds || value > maximumNanoseconds) throw new CommandFailure("date is outside the supported range");
  return value;
}

export function millisecondsInstant(value: number): bigint {
  if (!Number.isFinite(value) || Math.abs(value) > 8640000000000000) throw new CommandFailure("invalid clock or modification time");
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(value.toString())!;
  const fraction = match[3] ?? "";
  const coefficient = BigInt(`${match[2]}${fraction}`) * (match[1] ? -1n : 1n);
  const scale = Number(match[4] ?? 0) - fraction.length + 6;
  return boundedInstant(scale >= 0 ? coefficient * 10n ** BigInt(scale) : floorDivide(coefficient, 10n ** BigInt(-scale)));
}

export function utcMilliseconds(fields: CalendarFields): number {
  const date = new Date(0);
  date.setUTCFullYear(fields.year, fields.month - 1, fields.day);
  date.setUTCHours(fields.hour, fields.minute, fields.second, 0);
  const value = date.getTime();
  if (!Number.isFinite(value)) throw new CommandFailure("date is outside the supported range");
  return value;
}

function utcFields(milliseconds: number): CalendarFields {
  const date = new Date(milliseconds);
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(),
    hour: date.getUTCHours(), minute: date.getUTCMinutes(), second: date.getUTCSeconds() };
}

function sameFields(left: CalendarFields, right: CalendarFields): boolean {
  return left.year === right.year && left.month === right.month && left.day === right.day
    && left.hour === right.hour && left.minute === right.minute && left.second === right.second;
}

function checkCalendar(fields: CalendarFields): void {
  if (fields.month < 1 || fields.month > 12 || fields.day < 1 || fields.day > 31
    || fields.hour < 0 || fields.hour > 23 || fields.minute < 0 || fields.minute > 59 || fields.second < 0 || fields.second > 59
    || !sameFields(fields, utcFields(utcMilliseconds(fields)))) throw new CommandFailure("invalid calendar date or time");
}

function signedOffset(text: string): number {
  const match = /^([+-])(\d{1,2})(?::?(\d{2}))?(?::(\d{2}))?$/.exec(text);
  if (!match) throw new CommandFailure(`unsupported UTC offset: ${text}`);
  const hours = Number(match[2]), minutes = Number(match[3] ?? 0), seconds = Number(match[4] ?? 0);
  if (hours > 23 || minutes > 59 || seconds > 59) throw new CommandFailure(`invalid UTC offset: ${text}`);
  return (match[1] === "-" ? -1 : 1) * (hours * 3600 + minutes * 60 + seconds);
}

function posixSeconds(text: string, maximumHours: number, input: string): number {
  const match = /^([+-]?)(\d{1,3})(?::(\d{1,2}))?(?::(\d{1,2}))?$/.exec(text);
  if (!match || Number(match[2]) > maximumHours || Number(match[3] ?? 0) > 59 || Number(match[4] ?? 0) > 59) {
    throw new CommandFailure(`unsupported virtual TZ: ${input}`);
  }
  return (match[1] === "-" ? -1 : 1) * (Number(match[2]) * 3600 + Number(match[3] ?? 0) * 60 + Number(match[4] ?? 0));
}

interface TransitionRule {
  readonly month: number;
  readonly week: number;
  readonly day: number;
  readonly julian: boolean;
  readonly seconds: number;
}

function transitionRule(text: string, input: string): TransitionRule {
  const match = /^(?:M(\d{1,2})\.(\d)\.(\d)|(J?)(\d{1,3}))(?:\/(.+))?$/.exec(text);
  if (!match) throw new CommandFailure(`unsupported virtual TZ: ${input}`);
  const month = Number(match[1] ?? 0), week = Number(match[2] ?? 0);
  const day = Number(match[3] ?? match[5]), julian = match[4] === "J";
  if (match[1] !== undefined ? month < 1 || month > 12 || week < 1 || week > 5 || day > 6
    : day < (julian ? 1 : 0) || day > 365) throw new CommandFailure(`unsupported virtual TZ: ${input}`);
  return { month, week, day, julian, seconds: posixSeconds(match[6] ?? "2", 167, input) };
}

function transitionMilliseconds(rule: TransitionRule, year: number, offset: number): number {
  let day = rule.day;
  if (rule.month) {
    const first = utcMilliseconds({ year, month: rule.month, day: 1, hour: 0, minute: 0, second: 0 });
    day = 1 + (rule.day - new Date(first).getUTCDay() + 7) % 7 + (rule.week - 1) * 7;
    const last = utcFields(utcMilliseconds({ year, month: rule.month + 1, day: 0, hour: 0, minute: 0, second: 0 })).day;
    if (day > last) day -= 7;
  } else if (rule.julian) {
    if (day >= 60 && year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)) day++;
  } else day++;
  return utcMilliseconds({ year, month: rule.month || 1, day, hour: 0, minute: 0, second: 0 })
    + (rule.seconds - offset) * 1000;
}

export class TimeZone {
  private readonly fixedOffset: number | undefined;
  private readonly formatter: Intl.DateTimeFormat | undefined;
  private readonly label: string;
  private readonly ianaZone: moment.MomentZone | null | undefined;
  private readonly daylight: { standardOffset: number; offset: number; label: string; start: TransitionRule; end: TransitionRule } | undefined;

  constructor(input: string, numericOffset = false) {
    const name = input.startsWith(":") ? input.slice(1) : input;
    const seasonal = /^([A-Za-z]{3,}|<[A-Za-z0-9+-]{3,}>)([+-]?\d{1,2}(?::\d{1,2}){0,2})([A-Za-z]{3,}|<[A-Za-z0-9+-]{3,}>)([+-]?\d{1,2}(?::\d{1,2}){0,2})?(?:,([^,]+),([^,]+))?$/.exec(name);
    this.label = name.startsWith("GMT") || name === "Etc/GMT" ? "GMT" : "UTC";
    if (numericOffset) this.fixedOffset = signedOffset(name);
    else if (["", "UTC", "UTC0", "GMT", "GMT0", "Etc/UTC", "Etc/GMT", "Z"].includes(name)) this.fixedOffset = 0;
    else if (seasonal) {
      this.label = seasonal[1]!.startsWith("<") ? seasonal[1]!.slice(1, -1) : seasonal[1]!;
      const standardOffset = -posixSeconds(seasonal[2]!, 24, input);
      this.daylight = { standardOffset, offset: seasonal[4] === undefined ? standardOffset + 3600 : -posixSeconds(seasonal[4], 24, input),
        label: seasonal[3]!.startsWith("<") ? seasonal[3]!.slice(1, -1) : seasonal[3]!,
        start: transitionRule(seasonal[5] ?? "M3.2.0", input), end: transitionRule(seasonal[6] ?? "M11.1.0", input) };
    }
    else {
      const fixed = /^([A-Za-z]{3,}|<[A-Za-z0-9+-]{3,}>)([+-]?)(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?$/.exec(name);
      if (fixed) {
        this.label = fixed[1]!.startsWith("<") ? fixed[1]!.slice(1, -1) : fixed[1]!;
        this.fixedOffset = -posixSeconds(name.slice(fixed[1]!.length), 24, input);
      }
      else {
        if (!/^[A-Za-z_+-][A-Za-z0-9_+.-]*(?:\/[A-Za-z0-9_+.-]+)*$/.test(name)) throw new CommandFailure(`unsupported virtual TZ: ${input}`);
        try {
          this.formatter = new Intl.DateTimeFormat("en-US-u-ca-gregory-nu-latn", { timeZone: name,
            year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
            era: "short", hourCycle: "h23", timeZoneName: "short" });
        } catch { this.fixedOffset = 0; }
        if (this.formatter) this.ianaZone = zone(name) ?? zone(this.formatter.resolvedOptions().timeZone);
      }
    }
  }

  fields(instant: bigint): ZonedFields {
    boundedInstant(instant);
    const seconds = floorDivide(instant, nanosecondsPerSecond);
    const milliseconds = Number(seconds * 1000n);
    let fields: CalendarFields, offset: number, zone: string;
    if (this.fixedOffset !== undefined) {
      fields = utcFields(milliseconds + this.fixedOffset * 1000);
      offset = this.fixedOffset;
      zone = this.label;
    } else if (this.daylight) {
      offset = this.daylight.standardOffset;
      zone = this.label;
      const year = utcFields(milliseconds).year;
      // Adjacent daylight intervals may touch or overlap. An end transition
      // must not cancel another year's active interval.
      for (const transitionYear of [year - 1, year, year + 1]) {
        const start = transitionMilliseconds(this.daylight.start, transitionYear, this.daylight.standardOffset);
        let end = transitionMilliseconds(this.daylight.end, transitionYear, this.daylight.offset);
        // Southern seasons finish in the year after they start.
        if (end <= start) end = transitionMilliseconds(this.daylight.end, transitionYear + 1, this.daylight.offset);
        if (start <= milliseconds && milliseconds < end) {
          offset = this.daylight.offset;
          zone = this.daylight.label;
          break;
        }
      }
      fields = utcFields(milliseconds + offset * 1000);
    } else {
      const parts = Object.fromEntries(this.formatter!.formatToParts(new Date(milliseconds)).map(part => [part.type, part.value]));
      const year = Number(parts.year);
      fields = { year: parts.era === "BC" ? 1 - year : year, month: Number(parts.month), day: Number(parts.day),
        hour: Number(parts.hour), minute: Number(parts.minute), second: Number(parts.second) };
      offset = (utcMilliseconds(fields) - milliseconds) / 1000;
      // Intl short names are localized display labels, not tzdata abbreviations.
      zone = this.ianaZone?.abbr(milliseconds) ?? parts.timeZoneName!;
    }
    checkCalendar(fields);
    return { ...fields, offset, zone };
  }

  instant(fields: CalendarFields, fraction = 0n, gapHandling: "reject" | "compatible" | number = "reject"): bigint {
    checkCalendar(fields);
    const wall = utcMilliseconds(fields);
    if (this.fixedOffset !== undefined) return boundedInstant(BigInt(wall) * 1000000n - BigInt(this.fixedOffset) * nanosecondsPerSecond + fraction);
    const offsets = new Set<number>();
    for (const days of [-2, -1, 0, 1, 2]) offsets.add(this.fields(BigInt(wall + days * 86400000) * 1000000n).offset);
    const candidates: bigint[] = [];
    const shifted: bigint[] = [];
    for (const offset of offsets) {
      const candidate = BigInt(wall) * 1000000n - BigInt(offset) * nanosecondsPerSecond + fraction;
      shifted.push(candidate);
      if (sameFields(this.fields(candidate), fields)) candidates.push(candidate);
    }
    if (candidates.length) {
      // Repeated local times resolve to their first occurrence.
      return boundedInstant(candidates.reduce((left, right) => left < right ? left : right));
    }
    if (gapHandling !== "reject") {
      // Explicit relative dates normalize DST gaps forward. When an entire
      // date is skipped, GNU instead retains the starting date's UTC offset.
      if (typeof gapHandling === "number" && Math.max(...offsets) - Math.min(...offsets) >= 86400) {
        return boundedInstant(BigInt(wall) * 1000000n - BigInt(gapHandling) * nanosecondsPerSecond + fraction);
      }
      return boundedInstant(shifted.reduce((left, right) => left > right ? left : right));
    }
    throw new CommandFailure("nonexistent local time in virtual TZ");
  }
}

function decimalEpoch(text: string): bigint | undefined {
  const match = /^@([+-]?)(\d+)(?:[.,](\d+))?$/.exec(text);
  if (!match) return undefined;
  if (match[2]!.replace(/^0+/, "").length > 13) throw new CommandFailure("date is outside the supported range");
  const fraction = match[3] ?? "";
  const magnitude = BigInt(match[2]!) * nanosecondsPerSecond + BigInt(fraction.slice(0, 9).padEnd(9, "0"));
  return boundedInstant(match[1] === "-" ? -magnitude - (/[1-9]/.test(fraction.slice(9)) ? 1n : 0n) : magnitude);
}

const dateZoneOffsets: Readonly<Record<string, string>> = {
  A: "+01", B: "+02", C: "+03", D: "+04", E: "+05", F: "+06",
  G: "+07", H: "+08", I: "+09", K: "+10", L: "+11", M: "+12",
  N: "-01", O: "-02", P: "-03", Q: "-04", R: "-05", S: "-06",
  T: "-07", U: "-08", V: "-09", W: "-10", X: "-11", Y: "-12",
  Z: "+00", UT: "+00", UTC: "+00", GMT: "+00", WET: "+00", BST: "+01",
  WEST: "+01", CET: "+01", CEST: "+02", MET: "+01", MEST: "+02",
  EET: "+02", EEST: "+03", MSK: "+03", MSD: "+04",
  AST: "-04", ADT: "-03", NST: "-03:30", NDT: "-02:30",
  EST: "-05", EDT: "-04", CST: "-06", CDT: "-05",
  MST: "-07", MDT: "-06", PST: "-08", PDT: "-07",
  AKST: "-09", AKDT: "-08", HST: "-10", JST: "+09", KST: "+09",
  NZST: "+12", NZDT: "+13"
};

function parsedZone(text: string | undefined, fallback: TimeZone, daylight: boolean): TimeZone {
  if (text === undefined) return fallback;
  const name = text.replaceAll(".", "").toUpperCase();
  if (name === "J" && !daylight) return fallback;
  if (daylight && (!Object.hasOwn(dateZoneOffsets, name)
    || ["BST", "WEST", "CEST", "MEST", "EEST", "MSD", "ADT", "NDT", "EDT", "CDT", "MDT", "PDT", "AKDT", "NZDT"].includes(name))) {
    throw new CommandFailure(`unsupported daylight date timezone: ${text}`);
  }
  if (name.startsWith("+") || name.startsWith("-")) return new TimeZone(name, true);
  // Date-string corrections use east-positive offsets, unlike POSIX TZ values.
  const correction = /^(?:UTC|GMT)([+-])(\d{1,2})(?::(\d{2}))?$/.exec(name);
  if (correction) return new TimeZone(`${correction[1]}${correction[2]!.padStart(2, "0")}:${correction[3] ?? "00"}`, true);
  const offset = dateZoneOffsets[name];
  if (offset === undefined) throw new CommandFailure(`unsupported date timezone: ${text}`);
  if (daylight) {
    const minutes = signedOffset(offset) / 60 + 60;
    return new TimeZone(`${minutes < 0 ? "-" : "+"}${String(Math.floor(Math.abs(minutes) / 60)).padStart(2, "0")}:${String(Math.abs(minutes) % 60).padStart(2, "0")}`, true);
  }
  return new TimeZone(offset, true);
}

export function parseDate(text: string, zone: TimeZone, now: () => bigint, checkBudget?: () => void): bigint {
  checkBudget?.();
  let value = text.trim();
  if (value.startsWith('TZ="')) {
    const end = value.indexOf('"', 4);
    if (end < 0) throw new CommandFailure(`unsupported or invalid date: ${value}`);
    zone = new TimeZone(value.slice(4, end));
    value = value.slice(end + 1).trim();
  }
  // Comments separate tokens and may nest. GNU treats an unfinished comment as
  // extending to the end of the input; scan iteratively to bound stack usage.
  if (value.includes("(")) {
    const parts: string[] = [];
    let depth = 0, start = 0;
    for (let index = 0; index < value.length; index++) {
      checkBudget?.();
      if (value[index] === "(") {
        if (depth++ === 0) parts.push(value.slice(start, index));
      } else if (value[index] === ")" && depth > 0 && --depth === 0) start = index + 1;
    }
    if (depth === 0) parts.push(value.slice(start));
    value = parts.join(" ").trim();
  }
  if (value === "") {
    const fields = zone.fields(now());
    return zone.instant({ ...fields, hour: 0, minute: 0, second: 0 }, 0n);
  }
  const epoch = decimalEpoch(value);
  if (epoch !== undefined) return epoch;
  // Only a sign may consume whitespace inside an amount; otherwise each separator
  // would retry the entire remaining whitespace run before failing to find digits.
  const relative = /(?:^|\s|(?<=[a-z])(?=[+-]))(?:(?:((?:[+-]\s*)?\d+(?:[.,]\d+)?|next|last|this)\s*)?(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|fortnights?|months?|years?)|(now|today|yesterday|tomorrow))(?:\s+(ago))?(?=\s|[+-]|\d|$)/gi;
  const absolute: string[] = [];
  let end = 0;
  let years = 0n, months = 0n, days = 0n, nanoseconds = 0n;
  for (const item of value.matchAll(relative)) {
    checkBudget?.();
    const prefix = value.slice(end, item.index);
    absolute.push(prefix);
    end = item.index + item[0].length;
    const keyword = item[3]?.toLowerCase();
    let ordinal = item[1]?.toLowerCase();
    // A signed integer immediately after HH:MM[:SS] belongs to the clock's
    // timezone. The following relative unit then has its default amount of one.
    if (ordinal && /^[+-]\s*\d+$/.test(ordinal)
      && /(?:^|[Tt\s])\d{1,2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?$/.test(prefix.trimEnd())) {
      absolute.push(ordinal.replace(/\s+/g, ""));
      ordinal = undefined;
    }
    const rawAmount = keyword ? (keyword === "yesterday" ? "-1" : keyword === "tomorrow" ? "1" : "0")
      : ordinal === "last" ? "-1" : ordinal === "this" ? "0" : ordinal === "next" || ordinal === undefined ? "1" : ordinal.replace(/\s+/g, "");
    const unit = item[2]?.toLowerCase() ?? "day";
    const direction = item[4] ? -1n : 1n;
    if (unit.startsWith("sec")) {
      nanoseconds += decimalEpoch(`@${rawAmount}`)! * direction;
      continue;
    }
    if (rawAmount.includes(".") || rawAmount.includes(",")) throw new CommandFailure(`unsupported or invalid date: ${value}`);
    if (rawAmount.replace(/^[+-]?0*/, "").length > 13) throw new CommandFailure("relative date is outside the supported range");
    const amount = BigInt(rawAmount) * direction;
    if (unit.startsWith("year")) years += amount;
    else if (unit.startsWith("month")) months += amount;
    else if (unit.startsWith("day")) days += amount;
    else if (unit.startsWith("week")) days += amount * 7n;
    else if (unit.startsWith("fortnight")) days += amount * 14n;
    else nanoseconds += amount * (unit.startsWith("h") ? 3600n : 60n) * nanosecondsPerSecond;
  }
  if (absolute.length) {
    absolute.push(value.slice(end));
    const remaining = absolute.join(" ").trim();
    const base = remaining === "" ? { instant: now(), zone } : parseAbsoluteDate(remaining, zone, now, checkBudget);
    let instant = base.instant;
    if (years || months || days) {
      const fields = base.zone.fields(instant);
      // Normalize combined calendar offsets once, then apply elapsed time across DST.
      const wall = utcMilliseconds({ ...fields, year: fields.year + Number(years),
        month: fields.month + Number(months), day: fields.day + Number(days) });
      const fraction = instant - floorDivide(instant, nanosecondsPerSecond) * nanosecondsPerSecond;
      // GNU retains the reference offset for purely relative input. Explicit
      // civil dates instead resolve the destination's local time and DST offset.
      instant = remaining === "" ? BigInt(wall) * 1000000n - BigInt(fields.offset) * nanosecondsPerSecond + fraction
        : base.zone.instant(utcFields(wall), fraction, fields.offset);
    }
    return boundedInstant(instant + nanoseconds);
  }
  return parseAbsoluteDate(value, zone, now, checkBudget).instant;
}

const weekdayOrdinals: Readonly<Record<string, number>> = {
  last: -1, this: 0, next: 1, first: 1, third: 3, fourth: 4, fifth: 5,
  sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12
};

function parseAbsoluteDate(value: string, zone: TimeZone, now: () => bigint, checkBudget?: () => void): { instant: bigint; zone: TimeZone } {
  const epoch = decimalEpoch(value);
  if (epoch !== undefined) return { instant: epoch, zone };
  let date: { year: string | undefined; month: number; day: number } | undefined;
  let time: { hour: number; minute: number; second: number; fraction: bigint } | undefined;
  let weekday = -1, ordinal = 0;
  let leadingWeekday = false;
  let timezone: RegExpExecArray | undefined;
  let remaining = value;
  while (remaining) {
    checkBudget?.();
    const prefix = /^(?:(last|this|next|first|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|[+-]?\d+)\s+)?([A-Za-z]+)\.?,?(?=\s|$)/i.exec(remaining);
    const dayOfWeek = prefix ? weekdayNames.findIndex(name => name.toLowerCase() === prefix[2]!.toLowerCase()
      || name.slice(0, 3).toLowerCase() === prefix[2]!.toLowerCase()) : -1;
    if (dayOfWeek >= 0) {
      if (weekday >= 0) throw new CommandFailure(`duplicate weekday: ${value}`);
      weekday = dayOfWeek;
      leadingWeekday = date === undefined;
      const amount = prefix![1]?.toLowerCase();
      ordinal = amount === undefined ? 0 : weekdayOrdinals[amount] ?? Number(amount);
      if (!Number.isSafeInteger(ordinal)) throw new CommandFailure("relative date is outside the supported range");
      remaining = remaining.slice(prefix![0].length).trimStart();
      continue;
    }
    const numeric = /^((?:\d{2}|\d{4,})\s*-\s*\d{1,2}\s*-\s*\d{1,2}|\d{4,}\/\d{1,2}\/\d{1,2}|\d{1,2}\/\d{1,2}(?:\/(?:\d{2}|\d{4,}))?|\d{8}|\d{6})(?=$|[A-Za-z+\s-])(?:[Tt](?=\d))?/.exec(remaining);
    if (numeric) {
      if (date) throw new CommandFailure(`duplicate calendar date: ${value}`);
      const text = numeric[1]!;
      const parts = text.includes("/") ? text.split("/") : text.includes("-") ? text.split("-").map(part => part.trim())
        : [text.slice(0, -4), text.slice(-4, -2), text.slice(-2)];
      const [year, month, day] = text.includes("/") && parts[0]!.length < 4
        ? [parts[2], parts[0]!, parts[1]!] : [parts[0]!, parts[1]!, parts[2]!];
      date = { year, month: Number(month), day: Number(day) };
      remaining = remaining.slice(numeric[0].length).trimStart();
      continue;
    }
    const monthFirst = /^([A-Za-z]+\.?)-(\d{1,2})-(\d{4,})(?=\s|$)/.exec(remaining)
      ?? /^([A-Za-z]+\.?)\s+(\d{1,2}),?(?:\s+(\d{4,}))?(?=\s|$)/.exec(remaining);
    const dayFirst = /^(\d{1,2})(?:\s+|-)?([A-Za-z]+\.?)(?:(?:\s+|-)?(\d{4,}))?(?=\s|$)/.exec(remaining);
    if (monthFirst || dayFirst) {
      let name = (monthFirst?.[1] ?? dayFirst![2]!).toLowerCase();
      if (name.length === 4 && name.endsWith(".")) name = name.slice(0, -1);
      if (name === "sept") name = "sep";
      const month = monthNames.findIndex(month => month.toLowerCase() === name || month.slice(0, 3).toLowerCase() === name) + 1;
      if (month > 0) {
        if (date) throw new CommandFailure(`duplicate calendar date: ${value}`);
        date = { year: monthFirst?.[3] ?? dayFirst?.[3], month, day: Number(monthFirst?.[2] ?? dayFirst![1]) };
        remaining = remaining.slice((monthFirst ?? dayFirst)![0].length).trimStart();
        continue;
      }
    }
    const clock = /^(\d{1,2})(?::(\d{2})(?::(\d{2})(?:[.,](\d+))?)?)?\s*(am|pm|a\.m\.|p\.m\.)?(?=$|[A-Za-z+\s-])/i.exec(remaining);
    const number = /^(\d+)(?=$|[A-Za-z+\s-])/.exec(remaining);
    // A bare year may follow a yearless date and a time (including date's own
    // default output). Otherwise one to four digits denote an hour or HHMM.
    if (number && date && date.year === undefined && time) {
      date.year = number[1]!;
      remaining = remaining.slice(number[0].length).trimStart();
      continue;
    }
    if (clock || number) {
      if (time || (!clock && number![1]!.length > 4)) throw new CommandFailure(`unsupported or invalid date: ${value}`);
      const digits = number?.[1];
      let hour = clock ? Number(clock[1]) : Number(digits!.slice(0, -2));
      if (clock?.[5]) {
        if (hour < 1 || hour > 12) throw new CommandFailure("invalid calendar date or time");
        hour = hour % 12 + (clock[5].toLowerCase().startsWith("p") ? 12 : 0);
      }
      time = { hour, minute: clock ? Number(clock[2] ?? 0) : Number(digits!.slice(-2)),
        second: Number(clock?.[3] ?? 0), fraction: BigInt((clock?.[4] ?? "").slice(0, 9).padEnd(9, "0")) };
      remaining = remaining.slice((clock ?? number)![0].length).trimStart();
      continue;
    }
    const zoneItem = /^([A-Za-z.]+(?:[+-]\d{1,2}(?::\d{2})?)?|[+-]\d{1,2}(?::?\d{2})?(?::\d{2})?)(?:\s+(DST))?(?=\s|$)/i.exec(remaining);
    if (zoneItem) {
      if (timezone) throw new CommandFailure(`unsupported or invalid date (duplicate timezone): ${value}`);
      timezone = zoneItem;
      remaining = remaining.slice(zoneItem[0].length).trimStart();
      continue;
    }
    throw new CommandFailure(`unsupported or invalid date: ${value}`);
  }
  if (!date && !time && weekday < 0) throw new CommandFailure(`unsupported or invalid date: ${value}`);
  const sourceZone = parsedZone(timezone?.[1], zone, timezone?.[2] !== undefined);
  let year: number, month: number, day: number;
  if (date) {
    // GNU date maps two-digit years to 1969–2068; longer years stay literal.
    year = date.year === undefined ? sourceZone.fields(now()).year
      : Number(date.year) + (date.year.length === 2 ? (Number(date.year) <= 68 ? 2000 : 1900) : 0);
    ({ month, day } = date);
  } else {
    const fields = sourceZone.fields(now());
    let days = 0;
    if (weekday >= 0) {
      days = (weekday - new Date(utcMilliseconds(fields)).getUTCDay() + 7) % 7;
      days += 7 * (ordinal - (ordinal > 0 && days > 0 ? 1 : 0));
    }
    ({ year, month, day } = utcFields(utcMilliseconds({ ...fields, day: fields.day + days })));
  }
  const fields: CalendarFields = { year, month, day, hour: time?.hour ?? 0, minute: time?.minute ?? 0, second: time?.second ?? 0 };
  const instant = sourceZone.instant(fields, time?.fraction ?? 0n);
  // An explicit date takes precedence over a trailing weekday item.
  if (leadingWeekday && new Date(utcMilliseconds(fields)).getUTCDay() !== weekday) {
    throw new CommandFailure("weekday does not match calendar date");
  }
  return { instant, zone: sourceZone };
}
