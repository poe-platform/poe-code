import { TimeZone } from "safe-bash-calendar-engine/time-env/calendar";
import { formatDate } from "safe-bash-calendar-engine/time-env/format";
import { CommandFailure, settings } from "safe-bash-calendar-engine/time-env/shared";
import { yieldTurn } from "safe-bash-contracts/yield";
import { UsageError } from "safe-bash-io-engine/internal";

/** Bash strftime using the shared glibc locale data. */
export async function printfTime(format: string, seconds: bigint, env: Readonly<Record<string, string>>, signal: AbortSignal): Promise<string> {
  const locale = env.LC_ALL || env.LC_TIME || env.LANG || "C";
  const parts: string[] = [];
  let size = 0;
  const append = (part: string): void => {
    size += part.length;
    if (size > 1_000_000) throw new UsageError("time format is too large");
    parts.push(part);
  };
  for (let offset = 0; offset < format.length;) {
    if (offset % 1024 === 0) await yieldTurn(signal);
    const character = format[offset++]!;
    if (character !== "%") { append(character); continue; }
    const flagsStart = offset;
    while (offset < format.length && "-_0^#".includes(format[offset]!)) {
      offset++;
      if (offset % 1024 === 0) await yieldTurn(signal);
    }
    const widthStart = offset;
    while (offset < format.length && format[offset]! >= "0" && format[offset]! <= "9") {
      offset++;
      if (offset % 1024 === 0) await yieldTurn(signal);
    }
    // Bash/glibc retains explicit minimum widths after '-', unlike GNU date.
    const flags = offset > widthStart ? format.slice(flagsStart, offset).replaceAll("-", "_")
      : format.slice(flagsStart, offset);
    const modifier = format[offset] === "E" || format[offset] === "O" ? format[offset++]! : "";
    const code = format[offset++];
    if (code === "%") append("%%");
    else if (code === "+") append("%a %b %e %H:%M:%S %Z %Y");
    else if (code === "v") append("%e-%b-%Y");
    else if (code !== undefined && "aAbBcCdeDFgGhHIjklmMnpPrRsStTuUVwWxXyYzZ".includes(code)) append(`%${flags}${modifier}${code}`);
    // Escape the percent so the date formatter preserves the entire unknown token.
    else append(`%%${format.slice(flagsStart, offset)}`);
  }
  try {
    const value = formatDate(parts.join(""), seconds * 1_000_000_000n, new TimeZone(env.TZ ?? "UTC"),
      settings({ limits: { maxOutputBytes: 1_000_000, maxFormatWidth: 1_000_000 } }).limits, locale, undefined, undefined, undefined, "strftime");
    return value.slice(0, -1);
  } catch (error) {
    if (error instanceof CommandFailure) throw new UsageError(error.message);
    throw error;
  }
}
