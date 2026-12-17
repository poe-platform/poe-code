import { MikeError } from "./native-work.js";
import { isTimestamp } from "./timestamp.js";

export const rfc3339 = "2006-01-02T15:04:05Z07:00";
const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const tokens = ["January", "Monday", "Z07:00:00", "-07:00:00", "Z070000", "-070000", "Z07:00", "-07:00", "2006", "Z0700", "-0700", "__2", "002", "Jan", "Mon", "MST", "Z07", "-07", "01", "02", "03", "04", "05", "06", "15", "_2", "PM", "pm", "1", "2", "3", "4", "5"];
export interface DateTime { date: Date; offset: number; zone: string; fraction: string }

function parts(layout: string): { text: string; token: boolean }[] {
  const result: { text: string; token: boolean }[] = [];
  for (let at = 0; at < layout.length;) {
    let token = tokens.find(token => layout.startsWith(token, at));
    if ((layout[at] === "." || layout[at] === ",") && (layout[at + 1] === "0" || layout[at + 1] === "9")) {
      let end = at + 2;
      while (layout[end] === layout[at + 1]) end++;
      token = layout.slice(at, end);
    }
    if (token) { result.push({ text: token, token: true }); at += token.length; }
    else { result.push({ text: layout[at++]!, token: false }); }
  }
  return result;
}

export function parseDateTime(text: string, layout = rfc3339): DateTime {
  if (layout === rfc3339 && text.length === 10 && isTimestamp(text)) layout = "2006-01-02";
  let at = 0, year = 0, month = 1, day = 1, hour = 0, minute = 0, second = 0, offset = 0, zone = "UTC", fraction = "", meridiem = "", yearDay = 0;
  const fail = (): never => { throw new MikeError(`cannot parse ${JSON.stringify(text)} as ${JSON.stringify(layout)}`); };
  const digit = () => text[at] !== undefined && text[at]! >= "0" && text[at]! <= "9";
  const number = (min: number, max = min): number => {
    const start = at;
    while (digit() && at - start < max) at++;
    if (at - start < min) fail();
    return Number(text.slice(start, at));
  };
  const word = (names: string[]): number => {
    const index = names.findIndex(name => text.slice(at, at + name.length).toLowerCase() === name.toLowerCase());
    if (index < 0) return fail();
    at += names[index]!.length;
    return index;
  };
  const sequence = parts(layout);
  for (let index = 0; index < sequence.length; index++) {
    const part = sequence[index]!;
    const token = part.text;
    if (!part.token) {
      if (token === " ") { if (text[at] !== " ") fail(); while (text[at] === " ") at++; }
      else { if (!text.startsWith(token, at)) fail(); at += token.length; }
      continue;
    }
    if (token === "2006") year = number(4);
    else if (token === "06") { year = number(2); year += year >= 69 ? 1900 : 2000; }
    else if (token === "January" || token === "Jan") month = word(token === "Jan" ? months.map(name => name.slice(0, 3)) : months) + 1;
    else if (token === "Monday" || token === "Mon") word(token === "Mon" ? weekdays.map(name => name.slice(0, 3)) : weekdays);
    else if (token === "01" || token === "1") month = number(token.length, 2);
    else if (token === "02" || token === "2" || token === "_2") { if (token === "_2" && text[at] === " ") at++; day = number(token === "02" ? 2 : 1, 2); }
    else if (token === "002" || token === "__2") { while (text[at] === " ") at++; yearDay = number(token === "002" ? 3 : 1, 3); }
    else if (token === "15" || token === "03" || token === "3") hour = number(token === "03" ? 2 : 1, 2);
    else if (token === "04" || token === "4") minute = number(token.length, 2);
    else if (token === "05" || token === "5") {
      second = number(token.length, 2);
      if ((text[at] === "." || text[at] === ",") && ![".", ","].includes(sequence[index + 1]?.text[0] ?? "")) {
        at++; const start = at; while (digit()) at++; if (at === start) fail(); fraction = text.slice(start, at);
      }
    } else if (token === "PM" || token === "pm") { meridiem = text.slice(at, at + 2).toUpperCase(); if (meridiem !== "AM" && meridiem !== "PM") fail(); at += 2; }
    else if (token === "MST") {
      const start = at;
      while (text[at] !== undefined && text[at]! >= "A" && text[at]! <= "Z") at++;
      if (at === start) fail();
      zone = text.slice(start, at);
    } else if (token[0] === "Z" || token[0] === "-") {
      if (token[0] === "Z" && text[at] === "Z") { at++; continue; }
      const sign = text[at++] === "-" ? -1 : text[at - 1] === "+" ? 1 : fail();
      const hours = number(2);
      let minutes = 0, seconds = 0;
      if (token.length > 3) { if (token[3] === ":" && text[at++] !== ":") fail(); minutes = number(2); }
      if (token.length > 6) { if (token.includes(":") && text[at++] !== ":") fail(); seconds = number(2); }
      if (hours > 24 || minutes > 60 || seconds > 60) fail();
      offset = sign * (hours * 60 + minutes + seconds / 60);
      zone = offset === 0 ? "UTC" : "";
    } else if (token[0] === "." || token[0] === ",") {
      if (text[at] !== "." && text[at] !== ",") { if (token[1] === "9") continue; fail(); }
      at++; const start = at;
      while (digit() && at - start < token.length - 1) at++;
      if (token[1] === "0" && at - start !== token.length - 1) fail();
      fraction = text.slice(start, at);
    }
  }
  if (at !== text.length || month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) fail();
  if (meridiem) { if (hour < 1 || hour > 12) fail(); hour = hour % 12 + (meridiem === "PM" ? 12 : 0); }
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, Number(fraction.slice(0, 3).padEnd(3, "0")));
  if (date.getUTCMonth() !== month - 1) fail();
  if (yearDay) { date.setUTCMonth(0, yearDay); if (date.getUTCFullYear() !== year) fail(); }
  date.setTime(date.getTime() - offset * 60000);
  return { date, offset, zone, fraction };
}

export function inTimezone(value: DateTime, name: string): DateTime {
  try {
    const timeZone = name.toLowerCase() === "utc" || name.toLowerCase() === "local" ? "UTC" : name;
    const fields = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZoneName: "short" }).formatToParts(value.date);
    const field = (type: Intl.DateTimeFormatPartTypes) => fields.find(part => part.type === type)!.value;
    const local = new Date(0);
    local.setUTCFullYear(Number(field("year")), Number(field("month")) - 1, Number(field("day")));
    local.setUTCHours(Number(field("hour")), Number(field("minute")), Number(field("second")), value.date.getUTCMilliseconds());
    const offset = (local.getTime() - value.date.getTime()) / 60000;
    // English AU supplies the IANA abbreviations for Australian locations.
    const zone = timeZone.startsWith("Australia/") ? new Intl.DateTimeFormat("en-AU", { timeZone, timeZoneName: "short" }).formatToParts(value.date).find(part => part.type === "timeZoneName")!.value : field("timeZoneName");
    return { ...value, offset, zone };
  } catch { throw new MikeError(`unknown time zone ${name}`); }
}

export function formatDateTime(value: DateTime, layout = rfc3339): string {
  const date = new Date(value.date.getTime() + value.offset * 60000);
  const pad = (value: number, width = 2) => String(value).padStart(width, "0");
  const hour = date.getUTCHours(), month = date.getUTCMonth(), year = date.getUTCFullYear(), day = date.getUTCDate();
  const start = new Date(date); start.setUTCMonth(0, 1); start.setUTCHours(0, 0, 0, 0);
  const yearDay = Math.floor((date.getTime() - start.getTime()) / 86400000) + 1;
  const fields: Record<string, string> = {
    "2006": pad(year, 4), "06": pad(year % 100), January: months[month]!, Jan: months[month]!.slice(0, 3),
    Monday: weekdays[date.getUTCDay()]!, Mon: weekdays[date.getUTCDay()]!.slice(0, 3),
    "01": pad(month + 1), "1": String(month + 1), "02": pad(day), "2": String(day), _2: String(day).padStart(2, " "),
    "002": pad(yearDay, 3), __2: String(yearDay).padStart(3, " "), "15": pad(hour), "03": pad(hour % 12 || 12), "3": String(hour % 12 || 12),
    "04": pad(date.getUTCMinutes()), "4": String(date.getUTCMinutes()), "05": pad(date.getUTCSeconds()), "5": String(date.getUTCSeconds()),
    PM: hour < 12 ? "AM" : "PM", pm: hour < 12 ? "am" : "pm", MST: value.zone || `${value.offset < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(value.offset) / 60))}${pad(Math.abs(value.offset) % 60)}`,
  };
  return parts(layout).map(({ text, token }) => {
    if (!token) return text;
    if (fields[text] !== undefined) return fields[text];
    if (text[0] === "." || text[0] === ",") {
      let fraction = value.fraction.padEnd(text.length - 1, "0").slice(0, text.length - 1);
      if (text[1] === "9") while (fraction.endsWith("0")) fraction = fraction.slice(0, -1);
      return fraction ? text[0] + fraction : "";
    }
    if (text[0] === "Z" && value.offset === 0) return "Z";
    const absolute = Math.abs(value.offset), separator = text.includes(":") ? ":" : "";
    return (value.offset < 0 ? "-" : "+") + pad(Math.floor(absolute / 60)) + (text.length > 3 ? separator + pad(Math.floor(absolute % 60)) : "") + (text.length > 6 ? separator + pad(Math.round(absolute * 60) % 60) : "");
  }).join("");
}
