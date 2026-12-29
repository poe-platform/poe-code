import { TimeZone } from "safe-bash-calendar-engine/time-env/calendar";
import { formatDate } from "safe-bash-calendar-engine/time-env/format";
import { CommandFailure, settings } from "safe-bash-calendar-engine/time-env/shared";
import { yieldTurn } from "safe-bash-contracts/yield";
import { UsageError } from "safe-bash-io-engine/internal";

/** Bash strftime using the shared glibc locale data. */
export async function printfTime(format: string, seconds: bigint, env: Readonly<Record<string, string>>, signal: AbortSignal, maxWidth = Infinity): Promise<string> {
  const locale = env.LC_ALL || env.LC_TIME || env.LANG || "C";
  const parts: string[] = [];
  for (let offset = 0; offset < format.length;) {
    if (offset % 1024 === 0) await yieldTurn(signal);
    const character = format[offset++]!;
    if (character !== "%") { parts.push(character); continue; }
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
    if (code === "%") parts.push("%%");
    else if (code === "+") parts.push("%a %b %e %H:%M:%S %Z %Y");
    else if (code === "v") parts.push("%e-%b-%Y");
    else if (code !== undefined && "aAbBcCdeDFgGhHIjklmMnpPrRsStTuUVwWxXyYzZ".includes(code)) parts.push(`%${flags}${modifier}${code}`);
    // Escape the percent so the date formatter preserves the entire unknown token.
    else parts.push(`%%${format.slice(flagsStart, offset)}`);
  }
  try {
    const value = formatDate(parts.join(""), seconds * 1_000_000_000n, new TimeZone(env.TZ ?? "UTC"),
      { ...settings({}).limits, maxFormatWidth: maxWidth }, locale, undefined, undefined, undefined, "strftime");
    return value.slice(0, -1);
  } catch (error) {
    if (error instanceof CommandFailure) throw new UsageError(error.message);
    throw error;
  }
}
