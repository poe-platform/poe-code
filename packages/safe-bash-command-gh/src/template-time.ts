import { FormatOutput } from "./format-output.js";

function parseTime(input: unknown): { date: Date; local: Date; offset: string; fraction: string } {
  if (typeof input !== "string") throw new Error("time helper expects an RFC3339 string");
  const offsetStart = input.endsWith("Z") ? input.length - 1 : input.length - 6;
  const offset = input.slice(offsetStart);
  const fraction = input.slice(19, offsetStart);
  const digits = (value: string) => value.length > 0 && [...value].every(c => c >= "0" && c <= "9");
  const validOffset = offset === "Z" || ((offset[0] === "+" || offset[0] === "-") && offset[3] === ":" &&
    digits(offset.slice(1, 3)) && digits(offset.slice(4)) && Number(offset.slice(1, 3)) < 24 && Number(offset.slice(4)) < 60);
  const local = new Date(input.slice(0, 19) + "Z");
  const date = new Date(input);
  if (input[4] !== "-" || input[7] !== "-" || input[10] !== "T" || input[13] !== ":" || input[16] !== ":" ||
      ![input.slice(0, 4), input.slice(5, 7), input.slice(8, 10), input.slice(11, 13), input.slice(14, 16), input.slice(17, 19)].every(digits) ||
      !validOffset || (fraction !== "" && (fraction[0] !== "." || !digits(fraction.slice(1)))) ||
      !Number.isFinite(date.getTime()) || !Number.isFinite(local.getTime()) || local.toISOString().slice(0, 19) !== input.slice(0, 19)) {
    throw new Error(`invalid RFC3339 time: ${input}`);
  }
  return { date, local, offset: offset.slice(1) === "00:00" ? "Z" : offset, fraction: fraction.slice(1, 10).padEnd(9, "0") };
}

export function templateTimeAgo(input: unknown): string {
  const seconds = (Date.now() - parseTime(input).date.getTime()) / 1000;
  if (seconds < 60) return "just now";
  const units: Array<[number, string]> = [[31536000, "year"], [2592000, "month"], [86400, "day"], [3600, "hour"], [60, "minute"]];
  const [size, unit] = units.find(([size]) => seconds >= size)!;
  const count = Math.floor(seconds / size);
  return `${count} ${unit}${count === 1 ? "" : "s"} ago`;
}

export function* templateTimeFormat(layout: unknown, input: unknown, maxBytes = Infinity, signal?: AbortSignal): Generator<void, string> {
  if (typeof layout !== "string") throw new Error("timefmt expects a string layout");
  const { local: date, offset, fraction } = parseTime(input);
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const month = months[date.getUTCMonth()]!;
  const weekday = weekdays[date.getUTCDay()]!;
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  const zone = offset === "Z" ? "+00:00" : offset;
  const hour = date.getUTCHours();
  const yearDay = Math.floor((date.getTime() - new Date(`${pad(date.getUTCFullYear(), 4)}-01-01T00:00:00Z`).getTime()) / 86400000) + 1;
  const tokens: Record<string, string> = {
    January: month, Monday: weekday, "2006": pad(date.getUTCFullYear(), 4),
    "Z07:00:00": offset === "Z" ? "Z" : `${zone}:00`, "-07:00:00": `${zone}:00`,
    "Z070000": offset === "Z" ? "Z" : zone.split(":").join("") + "00", "-070000": zone.split(":").join("") + "00",
    "Z07:00": offset === "Z" ? "Z" : zone, "-07:00": zone,
    "Z0700": offset === "Z" ? "Z" : zone.split(":").join(""), "-0700": zone.split(":").join(""),
    "Z07": offset === "Z" ? "Z" : zone.slice(0, 3), "-07": zone.slice(0, 3),
    Jan: month.slice(0, 3), Mon: weekday.slice(0, 3), MST: offset === "Z" ? "UTC" : zone.split(":").join(""),
    "__2": String(yearDay).padStart(3, " "), "002": pad(yearDay, 3),
    "01": pad(date.getUTCMonth() + 1), "02": pad(date.getUTCDate()), "_2": String(date.getUTCDate()).padStart(2, " "),
    "06": pad(date.getUTCFullYear() % 100), "15": pad(hour), "03": pad(hour % 12 || 12),
    "04": pad(date.getUTCMinutes()), "05": pad(date.getUTCSeconds()), PM: hour < 12 ? "AM" : "PM", pm: hour < 12 ? "am" : "pm",
    "1": String(date.getUTCMonth() + 1), "2": String(date.getUTCDate()), "3": String(hour % 12 || 12),
    "4": String(date.getUTCMinutes()), "5": String(date.getUTCSeconds()),
  };
  const keys = Object.keys(tokens).sort((a, b) => b.length - a.length);
  const result = new FormatOutput(maxBytes, signal);
  for (let i = 0; i < layout.length;) {
    yield;
    if ((layout[i] === "." || layout[i] === ",") && (layout[i + 1] === "0" || layout[i + 1] === "9")) {
      let end = i + 1;
      while (layout[end] === layout[i + 1]) end++;
      let value = fraction.slice(0, Math.min(9, end - i - 1));
      if (layout[i + 1] === "9") while (value.endsWith("0")) value = value.slice(0, -1);
      if (value) result.append(layout[i] + value);
      i = end;
      continue;
    }
    const key = keys.find(key => layout.startsWith(key, i) &&
      (!(key === "Jan" || key === "Mon") || !(layout[i + 3]! >= "a" && layout[i + 3]! <= "z")));
    result.append((key ? tokens[key] : layout[i])!);
    i += key?.length ?? 1;
  }
  return result.text;
}
