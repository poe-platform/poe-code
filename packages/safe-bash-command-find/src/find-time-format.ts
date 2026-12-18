import { FsError, type CommandContext, type FuseStat } from "safe-bash-contracts";
import { boundedInstant, nanosecondsPerSecond, type TimeZone } from "safe-bash-calendar-engine/time-env/calendar";
import { DateFormatMemory, formatDate } from "safe-bash-calendar-engine/time-env/format";
import { settings } from "safe-bash-calendar-engine/time-env/shared";

const timeFields = { A: "atimeNs", C: "ctimeNs", T: "mtimeNs", B: "birthtimeNs" } as const;
const limits = settings({}).limits;

export function formatFindTime(stat: FuseStat, directive: string, zone: TimeZone | undefined,
  context: CommandContext, memory: DateFormatMemory): string {
  const instant = stat[timeFields[directive[0] as keyof typeof timeFields]];
  if (instant === undefined) {
    if (directive[0] === "B") return "";
    throw new FsError("ENOTSUP", { message: "timestamp unavailable" });
  }
  boundedInstant(instant);
  // Bounded integer/fraction strings and the final slice remain admitted until written.
  memory.reserve(512);
  const selector = directive[1]!;
  if (selector === "@") {
    const magnitude = instant < 0n ? -instant : instant;
    return `${instant < 0n ? "-" : ""}${magnitude / nanosecondsPerSecond}.${(magnitude % nanosecondsPerSecond).toString().padStart(9, "0")}`;
  }
  const pattern = selector === "+" ? "%Y-%m-%d+%T.%N"
    : selector === "S" ? "%S.%N" : selector === "T" ? "%T.%N" : `%${selector}`;
  const value = formatDate(pattern, instant, zone!, limits, "C", 1, context.checkBudget, memory);
  memory.reserve(value.length * 2);
  return value.slice(0, -1);
}
