import type { FuseStat } from "safe-bash-contracts";
import { permissionString } from "safe-bash-metadata-engine";
import { TimeZone } from "safe-bash-calendar-engine/time-env/calendar";
import { formatDate } from "safe-bash-calendar-engine/time-env/format";
import { bytesFrom, concatBytes } from "safe-bash-byte-engine";
import type { Arguments } from "./arguments.js";
import { escaped, type WalkBudget } from "./io.js";

export type Fields = Record<string, string | Uint8Array | number | bigint | null>;

export function sizeText(size: bigint, args: Arguments): string {
  if (!args.human) return String(size).padStart(11);
  const base = args.si ? 1000n : 1024n;
  let divisor = 1n, unit = 0;
  while (size >= divisor * base && unit < 8) { divisor *= base; unit++; }
  if (!unit) return String(size).padStart(4);
  const tenths = (size * 10n + divisor / 2n) / divisor;
  const value = tenths >= 100n ? String((size + divisor / 2n) / divisor) : `${tenths / 10n}.${tenths % 10n}`;
  return `${value}${(args.si ? "dkMGTPEZY" : "BKMGTPEZY")[unit]}`.padStart(4);
}

export function metadata(stat: FuseStat | undefined, size: bigint | undefined, args: Arguments, budget: WalkBudget): Fields {
  const fields: Fields = {};
  if (args.inodes) fields.inode = stat?.ino ?? null;
  if (args.device) fields.dev = stat?.dev ?? null;
  if (args.permissions) {
    fields.mode = stat?.mode === undefined ? null : (stat.mode & 0o7777).toString(8).padStart(4, "0");
    fields.prot = stat?.mode === undefined ? null : permissionString(stat.mode, stat.type);
  }
  if (args.user) fields.user = stat?.uid === undefined ? null : stat.uid === 0 ? "root" : String(stat.uid);
  if (args.group) fields.group = stat?.gid === undefined ? null : stat.gid === 0 ? "root" : String(stat.gid);
  if (args.size) fields.size = size === undefined ? null : args.human ? sizeText(size, args).trimStart() : size;
  if (args.date) {
    fields.time = null;
    if (stat?.mtimeNs !== undefined) {
      const now = BigInt(Date.now()) * 1000000n;
      const recent = stat.mtimeNs <= now && stat.mtimeNs + 16070400000000000n >= now;
      const { env } = budget.context;
      const zone = env.TZ || "UTC", locale = env.LC_ALL || env.LC_TIME || env.LANG || "C";
      budget.text(zone); budget.text(locale);
      fields.time = formatDate(args.timefmt ?? (recent ? "%b %e %R" : "%b %e  %Y"), stat.mtimeNs,
        new TimeZone(zone), { maxArguments: budget.limits.maxArguments, maxArgumentBytes: budget.limits.maxArgumentBytes,
          maxOutputBytes: budget.limits.maxOutputBytes, maxFormatWidth: budget.limits.maxOutputBytes,
          maxEnvironmentEntries: Infinity }, locale).slice(0, -1);
    }
  }
  return fields;
}

export function metadataText(fields: Fields, args: Arguments, budget: WalkBudget): string | Uint8Array {
  const parts: Uint8Array[] = [];
  for (const [key, value] of Object.entries(fields)) {
    if (key === "mode") continue;
    if (parts.length) parts.push(bytesFrom(" "));
    if (key === "time" && (typeof value === "string" || value instanceof Uint8Array)) {
      budget.outputText(value);
      parts.push(bytesFrom(value));
      continue;
    }
    let text = value === null ? "?" : String(value);
    if (key === "inode") text = text.padStart(7);
    else if (key === "dev") text = text.padStart(3);
    else if (key === "user" || key === "group") text = text.padEnd(8);
    else if (key === "size") text = text.padStart(args.human ? 4 : 11);
    parts.push(bytesFrom(escaped(text, budget)));
  }
  if (!parts.length) return "";
  budget.checkOutput(parts.reduce((size, part) => size + part.length, 4));
  return concatBytes([bytesFrom("["), ...parts, bytesFrom("]  ")]);
}
