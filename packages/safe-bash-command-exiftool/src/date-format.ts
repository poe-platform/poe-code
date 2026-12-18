import type { Resources } from "./resources.js";

const codes = "%YymdeHIMSpaAbBhjuwFTRDzZsnt";
export function validateDateFormat(format: string): void {
  for (let index = 0; index < format.length; index++) if (format[index] === "%") {
    const code = format[++index];
    if (code === undefined || !codes.includes(code)) throw new Error("Unsupported ExifTool date format conversion: %" + (code ?? ""));
  }
}

/** Format stored wall-clock components without consulting the host timezone. */
export function formatDate(value: string, format: string, resources: Resources): string {
  resources.admit("work", value.length + format.length * 64 + 512);
  resources.admit("retained", value.length * 4 + format.length * 128 + 2048);
  resources.admit("decoded", format.length * 64);
  if (value.length < 19 || ![":", "-"].includes(value[4]!) || value[7] !== value[4] || ![" ", "T"].includes(value[10]!) || value[13] !== ":" || value[16] !== ":") return value;
  for (const index of [0,1,2,3,5,6,8,9,11,12,14,15,17,18]) if (value[index]! < "0" || value[index]! > "9") return value;
  const year = value.slice(0, 4), month = value.slice(5, 7), day = value.slice(8, 10);
  const hour = value.slice(11, 13), minute = value.slice(14, 16), second = value.slice(17, 19);
  const date = new Date(0);
  date.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  date.setUTCHours(Number(hour), Number(minute), Number(second), 0);
  if (date.getUTCFullYear() !== Number(year) || date.getUTCMonth() + 1 !== Number(month) || date.getUTCDate() !== Number(day) || Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return value;
  let zone = value.slice(19);
  if (zone.startsWith(".")) { let end = 1; while (zone[end]! >= "0" && zone[end]! <= "9") end++; zone = zone.slice(end); }
  let offset = 0;
  if ((zone[0] === "+" || zone[0] === "-") && zone.length === 6 && zone[3] === ":") {
    const hours = Number(zone.slice(1, 3)), minutes = Number(zone.slice(4));
    if (!Number.isInteger(hours) || !Number.isInteger(minutes) || hours > 23 || minutes > 59) return value;
    offset = (hours * 60 + minutes) * (zone[0] === "-" ? -1 : 1);
    zone = zone.slice(0, 3) + zone.slice(4);
  } else if (zone === "Z" || zone === "") zone = "+0000";
  else return value;
  const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const start = new Date(date); start.setUTCMonth(0, 1); start.setUTCHours(0, 0, 0, 0);
  const fields: Readonly<Record<string, string>> = {
    "%": "%", Y: year, y: year.slice(2), m: month, d: day, e: String(Number(day)).padStart(2),
    H: hour, I: String(Number(hour) % 12 || 12).padStart(2, "0"), M: minute, S: second, p: Number(hour) < 12 ? "AM" : "PM",
    a: weekdays[date.getUTCDay()]!.slice(0, 3), A: weekdays[date.getUTCDay()]!, b: months[Number(month) - 1]!.slice(0, 3), B: months[Number(month) - 1]!, h: months[Number(month) - 1]!.slice(0, 3),
    j: String(Math.floor((date.getTime() - start.getTime()) / 86400000) + 1).padStart(3, "0"), u: String(date.getUTCDay() || 7), w: String(date.getUTCDay()),
    F: year + "-" + month + "-" + day, T: hour + ":" + minute + ":" + second, R: hour + ":" + minute, D: month + "/" + day + "/" + year.slice(2),
    z: zone, Z: offset === 0 ? "UTC" : zone, s: String(Math.floor(date.getTime() / 1000) - offset * 60), n: "\n", t: "\t",
  };
  let output = "";
  for (let index = 0; index < format.length; index++) output += format[index] === "%" ? fields[format[++index]!] : format[index];
  return output;
}
