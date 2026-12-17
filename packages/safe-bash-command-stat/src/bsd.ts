import { deviceField } from "./device.js";
import { readlinkFusePath, resolveFusePath } from "@poe-code/safe-fs/runtime-core";
import { FsError, type CommandContext, type FuseStat } from "safe-bash-contracts";
import { UsageError } from "safe-bash-io-engine/internal";
import { permissionString } from "safe-bash-metadata-engine";
import { TimeZone } from "safe-bash-calendar-engine/time-env/calendar";
import { formatDate } from "safe-bash-calendar-engine/time-env/format";

export const bsdFormats: Record<string, string> = {
  r: '%d %i %#Op %l %u %g %r %z %a %m %c %B %k %b %f %N',
  s: 'st_dev=%d st_ino=%i st_mode=%#Op st_nlink=%l st_uid=%u st_gid=%g st_rdev=%r st_size=%z st_atime=%a st_mtime=%m st_ctime=%c st_birthtime=%B st_blksize=%k st_blocks=%b st_flags=%f',
  x: '  File: "%N"\n  Size: %-12z FileType: %HT\n  Mode: (%04OLp/%Sp)         Uid: (%5u/%8Su)  Gid: (%5g/%8Sg)\nDevice: %Hd,%Ld   Inode: %i    Links: %l\nAccess: %Sa\nModify: %Sm\nChange: %Sc\n Birth: %SB',
};

export async function bsdField(context: CommandContext, path: string, name: string, stat: FuseStat,
  parsed: { code: string; output: string; sub: string }, precision: number | undefined,
  timeFormat: string | undefined, fileNumber: number, limit: number) {
  const { code, sub } = parsed;
  const output = parsed.output || (code === "p" ? "O" : "amcB".includes(code) ? "D" : "NRTYZ".includes(code) ? "S" : "U");
  const invalid = () => new UsageError(`unsupported BSD stat format: %${parsed.output}${sub}${code}`);
  if (sub && !"pdrT".includes(code)) throw invalid();
  let text: string | undefined;
  let value: number | bigint | undefined;
  const times: Record<string, bigint | undefined> = { a: stat.atimeNs, m: stat.mtimeNs, c: stat.ctimeNs, B: stat.birthtimeNs };
  if (Object.hasOwn(times, code)) {
    const instant = times[code];
    if (instant !== undefined) {
      if (output === "S") {
        text = formatDate(timeFormat ?? "%b %e %T %Y", instant, new TimeZone(context.env.TZ ?? "UTC"), {
          maxArguments: Infinity, maxArgumentBytes: Infinity, maxEnvironmentEntries: Infinity,
          maxOutputBytes: limit, maxFormatWidth: limit,
        }, context.env.LC_ALL || context.env.LC_TIME || context.env.LANG || "C").slice(0, -1);
      } else if (output === "F") {
        const places = precision ?? 9;
        const magnitude = instant < 0n ? -instant : instant;
        // Keep nanoseconds exact; formatting never passes through a floating point number.
        const fraction = (magnitude % 1_000_000_000n).toString().padStart(9, "0").slice(0, places).padEnd(places, "0");
        text = `${instant < 0n ? "-" : ""}${magnitude / 1_000_000_000n}${places ? "." + fraction : ""}`;
      } else value = instant / 1_000_000_000n;
    }
  } else if (output === "F") throw invalid();
  else if (code === "p") {
    if (stat.mode !== undefined) {
      if (output === "S") {
        text = permissionString(stat.mode, stat.type);
        if (sub) text = text.slice(sub === "H" ? 1 : sub === "M" ? 4 : 7, sub === "H" ? 4 : sub === "M" ? 7 : 10);
      } else value = sub === "H" ? (stat.mode & 0o170000) >> 12 : sub === "M" ? (stat.mode & 0o7000) >> 9 : sub === "L" ? stat.mode & 0o777 : stat.mode;
    }
  } else if (code === "u" || code === "g") {
    value = code === "u" ? stat.uid : stat.gid;
    if (output === "S" && value !== undefined) text = value === 0 ? "root" : String(value);
  } else if (code === "N") text = name;
  else if (code === "R") {
    const entry = await resolveFusePath(context.fs, path, { signal: context.signal, followFinal: true });
    try { text = new TextDecoder().decode(entry.canonicalPath.bytes()); }
    finally { await entry.forget(); }
  } else if (code === "Y") {
    text = stat.type === "symlink" ? (parsed.output === "S" ? " -> " : "") + await readlinkFusePath(context.fs, path, { signal: context.signal }) : "";
  } else if (code === "T") {
    if (sub === "M") throw invalid();
    text = sub === "H" ? {
      directory: "Directory", symlink: "Symbolic Link", character: "Character Device",
      fifo: "Fifo", socket: "Socket", file: "Regular File",
    }[stat.type] : {
      directory: "/", symlink: "@", character: "", fifo: "|", socket: "=",
      file: stat.mode !== undefined && (stat.mode & 0o111) ? "*" : "",
    }[stat.type];
  } else if (code === "Z") {
    if (stat.type === "character") {
      if (stat.rdevMajor !== undefined && stat.rdevMinor !== undefined) text = `${stat.rdevMajor},${stat.rdevMinor}`;
    } else text = String(stat.size);
  } else if (code === "d" || code === "r") {
    if (sub === "M") throw invalid();
    if (output === "S") throw new FsError("ENOTSUP", { message: "filesystem does not expose device names" });
    value = code === "d" && !sub ? stat.dev : deviceField(stat, sub + code);
  } else if (code === "n" || code === "t" || code === "%" || code === "@") {
    if (parsed.output || sub) throw invalid();
    text = code === "n" ? "\n" : code === "t" ? "\t" : code === "@" ? String(fileNumber) : "%";
  } else {
    const fields: Record<string, number | bigint | undefined> = {
      i: stat.ino, l: stat.nlink, z: stat.size, b: stat.allocatedBytes === undefined ? undefined : (stat.allocatedBytes + 511n) / 512n,
      k: stat.ioBlockSize, f: undefined, v: undefined,
    };
    if (!Object.hasOwn(fields, code) || output === "S" && code !== "f") throw invalid();
    value = fields[code];
  }
  if (text !== undefined && output !== "S" && output !== "F" && !"nt%@".includes(code)) throw invalid();
  const numeric = value !== undefined || output === "F" && text !== undefined;
  if (value !== undefined && text === undefined) text = value.toString(output === "O" ? 8 : output === "X" ? 16 : 10);
  // Unavailable fields are explicit, including BSD flags and inode generation.
  return { text: text ?? "?", numeric: numeric && output !== "S", signed: output === "D" || output === "F", code: output === "O" ? "a" : output === "X" ? "D" : "" };
}
