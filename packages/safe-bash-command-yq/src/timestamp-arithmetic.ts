import { MikeError } from "./native-work.js";
import { isTimestamp } from "./timestamp.js";

const durationUnits = new Map([["ns", 1n], ["us", 1000n], ["µs", 1000n], ["μs", 1000n],
  ["ms", 1_000_000n], ["s", 1_000_000_000n], ["m", 60_000_000_000n], ["h", 3_600_000_000_000n]]);

// Go durations are signed int64 nanoseconds, including compound/fractional units.
function duration(source: string, subtract: boolean): bigint {
  const text = subtract ? source.startsWith("-") ? source.slice(1) : `-${source}` : source;
  const fail = (reason = "invalid duration"): never => {
    throw new MikeError(`unable to parse duration [${source}]: time: ${reason} ${JSON.stringify(text)}`);
  };
  let at = text.startsWith("-") || text.startsWith("+") ? 1 : 0;
  const negative = text.startsWith("-");
  if (text.slice(at) === "0") return 0n;
  if (at === text.length) fail();
  const digit = () => text[at] !== undefined && text[at]! >= "0" && text[at]! <= "9";
  const limit = 1n << 63n;
  let total = 0n;
  while (at < text.length) {
    const start = at;
    let whole = 0n;
    while (digit()) {
      whole = whole * 10n + BigInt(text.charCodeAt(at++) - 48);
      if (whole > limit) fail();
    }
    const pre = at !== start;
    let fraction = 0n, scale = 1;
    let post = false, overflow = false;
    if (text[at] === ".") {
      at++;
      while (digit()) {
        post = true;
        const next = fraction * 10n + BigInt(text.charCodeAt(at++) - 48);
        if (next > limit) overflow = true;
        if (!overflow) { fraction = next; scale *= 10; }
      }
    }
    if (!pre && !post) fail();
    const unitStart = at;
    while (at < text.length && text[at] !== "." && !digit()) at++;
    if (at === unitStart) fail("missing unit in duration");
    const unitText = text.slice(unitStart, at);
    const unit = durationUnits.get(unitText) ?? fail(`unknown unit ${JSON.stringify(unitText)} in duration`);
    total += whole * unit + BigInt(Math.trunc(Number(fraction) * (Number(unit) / scale)));
    if (total > limit) fail();
  }
  if (!negative && total === limit) fail();
  return negative ? -total : total;
}

export function timestampArithmetic(text: string, rhs: string, subtract: boolean): string {
  const delta = duration(rhs, subtract);
  const failDate = (rest: string, layout: string): never => {
    throw new MikeError(`parsing time ${JSON.stringify(text)} as "2006-01-02": cannot parse ${JSON.stringify(rest)} as ${JSON.stringify(layout)}`);
  };
  const parts: number[] = [];
  let at = 0;
  for (const layout of ["2006", "-", "01", "-", "02"]) {
    const part = text.slice(at, at + layout.length);
    if (layout === "-" ? part !== "-" : part.length !== layout.length || [...part].some(char => char < "0" || char > "9")) failDate(text.slice(at), layout);
    at += layout.length;
    if (layout !== "-") parts.push(Number(part));
    if (layout === "01" && (parts[1]! < 1 || parts[1]! > 12)) throw new MikeError(`parsing time ${JSON.stringify(text)}: month out of range`);
  }
  let hour = 0, minute = 0, second = 0, nanos = 0n, zone = "Z";
  if (text.length > 10) {
    const time = text.slice(11);
    let zoneAt = 0;
    while (zoneAt < time.length && !["Z", "+", "-"].includes(time[zoneAt]!)) zoneAt++;
    const clock = time.slice(0, zoneAt).replace(",", ".").split(":");
    const seconds = clock[2]?.split(".") ?? [];
    if (text[10] !== "T" || !isTimestamp(text) || clock[1]?.length !== 2 || seconds[0]?.length !== 2) {
      throw new MikeError(`parsing time ${JSON.stringify(text)}: extra text: ${JSON.stringify(text.slice(10))}`);
    }
    hour = Number(clock[0]); minute = Number(clock[1]); second = Number(seconds[0]);
    nanos = BigInt((seconds[1] ?? "").slice(0, 9).padEnd(9, "0"));
    zone = time.slice(zoneAt);
    if (zone !== "Z") {
      const offset = Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4));
      zone = offset === 0 ? "Z" : `${zone[0]}${String(Math.floor(offset / 60)).padStart(2, "0")}:${String(offset % 60).padStart(2, "0")}`;
    }
  }
  if (!isTimestamp(text.slice(0, 10))) throw new MikeError(`parsing time ${JSON.stringify(text)}: day out of range`);
  const value = new Date(0);
  value.setUTCFullYear(parts[0]!, parts[1]! - 1, parts[2]!);
  value.setUTCHours(hour, minute, second, 0);
  const shifted = BigInt(value.getTime()) * 1_000_000n + nanos + delta;
  // Floor, including before the epoch: RFC3339 drops fractional seconds.
  const secondsSinceEpoch = shifted / 1_000_000_000n - (shifted < 0n && shifted % 1_000_000_000n !== 0n ? 1n : 0n);
  value.setTime(Number(secondsSinceEpoch) * 1000);
  const year = value.getUTCFullYear();
  return `${year < 0 ? "-" : ""}${String(Math.abs(year)).padStart(4, "0")}-${String(value.getUTCMonth() + 1).padStart(2, "0")}-${String(value.getUTCDate()).padStart(2, "0")}T${String(value.getUTCHours()).padStart(2, "0")}:${String(value.getUTCMinutes()).padStart(2, "0")}:${String(value.getUTCSeconds()).padStart(2, "0")}${zone}`;
}
