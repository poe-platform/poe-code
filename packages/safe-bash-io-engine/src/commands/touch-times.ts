import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { parseDate, TimeZone } from "safe-bash-calendar-engine/time-env/calendar";
import { CommandFailure } from "safe-bash-calendar-engine/time-env/shared";

export function touchTimes(
  date: string | undefined, timestamp: string | undefined, timezone: string,
  base: { readonly atimeNs: bigint; readonly mtimeNs: bigint },
): { readonly atimeNs: bigint; readonly mtimeNs: bigint } {
  try {
    const zone = new TimeZone(timezone);
    if (timestamp !== undefined) {
      const parts = timestamp.split(".");
      const digits = parts[0]!;
      if (parts.length > 2 || ![8, 10, 12].includes(digits.length)
        || [...digits].some(character => character < "0" || character > "9")
        || parts[1] !== undefined && (parts[1].length !== 2 || [...parts[1]].some(character => character < "0" || character > "9"))) {
        throw new CommandFailure(`invalid date format '${timestamp}'`);
      }
      const prefix = digits.slice(0, -8);
      const year = prefix.length === 4 ? Number(prefix) : prefix.length === 2
        ? Number(prefix) + (Number(prefix) >= 69 ? 1900 : 2000) : zone.fields(base.mtimeNs).year;
      const fields = digits.slice(-8);
      const second = Number(parts[1] ?? 0);
      const instant = zone.instant({ year, month: Number(fields.slice(0, 2)), day: Number(fields.slice(2, 4)),
        hour: Number(fields.slice(4, 6)), minute: Number(fields.slice(6, 8)), second: second === 60 ? 59 : second });
      const nanoseconds = instant + (second === 60 ? 1000000000n : 0n);
      return { atimeNs: nanoseconds, mtimeNs: nanoseconds };
    }
    if (date === undefined) return base;
    return { atimeNs: parseDate(date, zone, () => base.atimeNs),
      mtimeNs: parseDate(date, zone, () => base.mtimeNs) };
  } catch (error) {
    if (error instanceof CommandFailure) throw new PublicDiagnostic(error.message);
    throw error;
  }
}
