import { statFusePath, readlinkFusePath, resolveFusePath } from "@poe-code/safe-fs/runtime-core";
import { deviceField } from "./device.js";
import { bsdField, bsdFormats } from "./bsd.js";
const syncStatEncoder = new TextEncoder();
const syncStatDecoder = new TextDecoder();
function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1) return chunks[0]!;
  let total = 0;
  for (let i = 0; i < chunks.length; i++) total += chunks[i]!.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i]!;
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}
function allocSpaces(length: number): Uint8Array {
  const out = new Uint8Array(length);
  out.fill(32);
  return out;
}
import { FsError, getCommandArguments, writeBytes, type CommandArguments, type CommandContext, type FuseStat } from "safe-bash-contracts";
import { escapeText, quoteShellOperand } from "safe-bash-contracts/escaping";
import { TimeZone } from "safe-bash-calendar-engine/time-env/calendar";
import { gnuInformationSync } from "safe-bash-io-engine/gnu-information";
import { codeOf, diagnostic, pathOf, requireOperands, UsageError } from "safe-bash-io-engine/internal";
import { metadataCommand, permissionString, settings, type MetadataCommandsOptions } from "safe-bash-metadata-engine";

/** Filesystem counters use statfs units: blocks are measured in frsize bytes. */
export interface StatFileSystem {
  readonly bavail?: number | bigint;
  readonly blocks?: number | bigint;
  readonly files?: number | bigint;
  readonly ffree?: number | bigint;
  readonly bfree?: number | bigint;
  readonly fsid?: number | bigint;
  readonly namelen?: number | bigint;
  readonly bsize?: number | bigint;
  readonly frsize?: number | bigint;
  readonly type?: number | bigint;
  readonly typeName?: string;
}

export interface StatCommandsOptions extends MetadataCommandsOptions {
  /** Read statistics for a validated, symlink-resolved path in context.fs.
   * Omitted counters are unknown; this hook must not infer host filesystem access. */
  readonly statfs?: (path: string, context: CommandContext) => StatFileSystem | Promise<StatFileSystem>;
}

function parse(values: CommandArguments) {
  const { args } = values;
  let follow = false;
  let filesystem = false;
  let terse = false;
  let format: Uint8Array | undefined;
  let printf = false;
  let bsd = false;
  let newline = true;
  let quiet = false;
  let timeFormat: string | undefined;
  let literal = false;
  let cached = "default";
  let information: string | undefined;
  const paths: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]!;
    if (literal || argument === "-" || !argument.startsWith("-")) paths.push(argument);
    else if (argument === "--") literal = true;
    else if (argument.startsWith("--")) {
      const equal = argument.indexOf("=");
      const spelling = equal < 0 ? argument : argument.slice(0, equal);
      const matches = ["--cached", "--dereference", "--file-system", "--format", "--printf", "--terse", "--help", "--version"]
        .filter(option => option.startsWith(spelling));
      if (matches.length === 0) throw new UsageError(`unrecognized option '${argument}'`);
      if (matches.length > 1) throw new UsageError(`option '${spelling}' is ambiguous`);
      const option = matches[0]!;
      if (["--cached", "--format", "--printf"].includes(option)) {
        const value = equal < 0 ? args[++index] : argument.slice(equal + 1);
        if (value === undefined) throw new UsageError(`option '${spelling}' requires an argument`);
        if (option === "--cached") {
          const mode = value && ["always", "never", "default"].find(mode => mode.startsWith(value));
          if (!mode) throw new UsageError(`invalid argument '${value}' for '--cached'`);
          cached = mode;
        } else {
          bsd = false;
          printf = option === "--printf";
          format = values.bytes(index)!.subarray(equal < 0 ? 0 : equal + 1);
        }
      } else {
        if (equal >= 0) throw new UsageError(`option '${spelling}' doesn't allow an argument`);
        if (option === "--dereference") follow = true;
        else if (option === "--file-system") filesystem = true;
        else if (option === "--terse") terse = true;
        else { information = option; break; }
      }
    } else {
      for (let offset = 1; offset < argument.length; offset++) {
        if (argument[offset] === "L") follow = true;
        else if (argument[offset] === "f") {
          const next = args[index + 1];
          const formatOption = next?.startsWith("-");
          if (offset === argument.length - 1 && next !== undefined && !formatOption && (index + 2 < args.length || paths.length > 0)) {
            format = values.bytes(++index);
            bsd = true;
            filesystem = false;
            printf = false;
          } else filesystem = true;
        }
        else if (argument[offset] === "n") newline = false;
        else if (argument[offset] === "q") quiet = true;
        else if (argument[offset] === "r" || argument[offset] === "s" || argument[offset] === "x") {
          format = syncStatEncoder.encode(bsdFormats[argument[offset]!]!);
          if (argument[offset] === "x") timeFormat ??= "%a %b %e %T %Y";
          bsd = true;
          filesystem = false;
          printf = false;
        }
        else if (argument[offset] === "t") {
          const attached = argument.slice(offset + 1);
          const next = args[index + 1];
          if (attached || (!filesystem && next !== undefined && !next.startsWith("-") && (index + 2 < args.length || paths.length > 0))) {
            timeFormat = attached || args[++index];
            break;
          }
          terse = true;
        }
        else if (argument[offset] === "c") {
          format = offset + 1 < argument.length ? values.bytes(index)!.subarray(offset + 1) : values.bytes(++index);
          if (format === undefined) throw new UsageError("missing format for '-c'");
          printf = false;
          bsd = false;
          break;
        } else throw new UsageError(`unrecognized option '${argument}'`);
      }
    }
  }
  if (!information) requireOperands(paths);
  return { follow, filesystem, terse, format, printf, paths, bsd, cached, information, newline, quiet, timeFormat };
}

function quoted(text: string, style: string, env: CommandContext["env"]): string {
  if (style === "literal") return text;
  const locale = (env.LC_ALL || env.LC_CTYPE || env.LANG || "C").toLowerCase();
  const utf8 = locale.includes("utf-8") || locale.includes("utf8");
  const nonprintable = (character: string): boolean => {
    const point = character.codePointAt(0)!;
    return point < 32 || point >= 127 && (!utf8 || point <= 159 || point === 0x2028 || point === 0x2029);
  };
  if (["shell", "shell-always", "shell-escape", "shell-escape-always"].includes(style)) {
    const escaped = style.startsWith("shell-escape");
    const special = [...text].some(character => " \t\n\r\"'`$&*;<>?[\\]^|=(){}!".includes(character)
      || escaped && nonprintable(character));
    if (!style.endsWith("always") && text && !special && !"#~".includes(text[0]!)) return text;
    if (escaped) return quoteShellOperand(text, utf8);
    if (text.includes("'") && !["$", "`", "\\", '"'].some(character => text.includes(character))) return `"${text}"`;
    return "'" + text.split("'").join("'\\''") + "'";
  }
  if (!["c", "c-maybe", "escape", "locale", "clocale"].includes(style)) throw new FsError("ENOTSUP", { message: `unsupported QUOTING_STYLE: ${style}` });
  if (style === "c-maybe" && ![...text].some(character => character === '"' || nonprintable(character))) return text;
  let open = '"', close = '"';
  if (style === "escape") open = close = "";
  else if (style === "locale" || style === "clocale") {
    open = utf8 ? "‘" : style === "locale" ? "'" : '"';
    close = utf8 ? "’" : open;
  }
  let result = open;
  for (const character of text) {
    if (character === "\\" || character === close) result += "\\" + character;
    else if (character === "\x07") result += "\\a";
    else result += nonprintable(character) ? escapeText(character, "display") : character;
  }
  return result + close;
}

function available<T extends number | bigint>(value: T | undefined, field: string): T {
  if (value === undefined) throw new FsError("ENOTSUP", { syscall: "stat", message: `filesystem does not expose ${field}` });
  if (typeof value === "number" && !Number.isFinite(value)) throw new FsError("EIO", { syscall: "stat", message: `invalid ${field}` });
  return value;
}

function timestamp(nanoseconds: bigint, zone: TimeZone): string {
  if (nanoseconds < -8_640_000_000_000_000_000_000n || nanoseconds > 8_640_000_000_000_000_000_000n) throw new FsError("EIO", { message: "invalid filesystem timestamp" });
  const remainder = ((nanoseconds % 1_000_000_000n) + 1_000_000_000n) % 1_000_000_000n;
  const fields = zone.fields(nanoseconds);
  const year = fields.year < 0 ? "-" + String(-fields.year).padStart(6, "0")
    : fields.year > 9999 ? "+" + String(fields.year).padStart(6, "0") : String(fields.year).padStart(4, "0");
  const date = [year, String(fields.month).padStart(2, "0"), String(fields.day).padStart(2, "0")].join("-");
  const time = [fields.hour, fields.minute, fields.second].map(value => String(value).padStart(2, "0")).join(":");
  const offset = Math.abs(fields.offset);
  return `${date} ${time}.${remainder.toString().padStart(9, "0")} ${fields.offset < 0 ? "-" : "+"}${String(Math.floor(offset / 3600)).padStart(2, "0")}${String(Math.floor(offset % 3600 / 60)).padStart(2, "0")}`;
}

function epoch(nanoseconds: bigint, precision: number): string {
  const magnitude = nanoseconds < 0n ? -nanoseconds : nanoseconds;
  const places = Math.min(precision, 9);
  const scale = 10n ** BigInt(places);
  const absolute = magnitude / (10n ** BigInt(9 - places));
  const fraction = absolute % scale;
  const seconds = nanoseconds < 0n && fraction === 0n ? (magnitude + 999_999_999n) / 1_000_000_000n : absolute / scale;
  const suffix = precision ? "." + fraction.toString().padStart(places, "0") + "0".repeat(precision - places) : "";
  return `${nanoseconds < 0n ? "-" : ""}${seconds}${suffix}`;
}

function directive(format: Uint8Array, start: number, bsd: boolean) {
  let index = start + 1;
  const flagsStart = index;
  while (index < format.length && [45, 43, 32, 35, 48].includes(format[index]!)) index++;
  const flags = syncStatDecoder.decode(format.subarray(flagsStart, index));
  const widthStart = index;
  while (index < format.length && format[index]! >= 48 && format[index]! <= 57) index++;
  const width = syncStatDecoder.decode(format.subarray(widthStart, index));
  let precision: string | undefined;
  if (format[index] === 46) {
    const precisionStart = ++index;
    while (index < format.length && format[index]! >= 48 && format[index]! <= 57) index++;
    precision = syncStatDecoder.decode(format.subarray(precisionStart, index));
  }
  let output = "";
  let sub = "";
  if (bsd && [68, 79, 85, 88, 70, 83].includes(format[index]!)) output = String.fromCharCode(format[index++]!);
  if (bsd && [72, 76, 77].includes(format[index]!)) sub = String.fromCharCode(format[index++]!);
  if (index === format.length) throw new UsageError("invalid stat format directive");
  let code = String.fromCharCode(format[index]!);
  if (!bsd && (code === "H" || code === "L") && (format[index + 1] === 100 || format[index + 1] === 114)) {
    code += String.fromCharCode(format[++index]!);
  }
  const codePoint = code.charCodeAt(0);
  if (bsd
    ? !"%@".includes(code) && !(codePoint >= 65 && codePoint <= 90) && !(codePoint >= 97 && codePoint <= 122)
    : codePoint < 33 || codePoint > 126 || ".*-+#0123456789".includes(code)) {
    throw new UsageError("invalid stat format directive");
  }
  return { code, flags, length: index + 1 - start, precision, width, output, sub };
}

function formatField(text: string, code: string, flags: string, width: number, precision: number | undefined, numeric: boolean, epoch: boolean, signed = epoch): Uint8Array {
  if (numeric) {
    const nonzero = !/^0+$/u.test(text);
    if (!epoch && precision !== undefined) text = precision === 0 && !nonzero ? "" : text.padStart(precision, "0");
    if (flags.includes("#")) text = code === "a" ? (text.startsWith("0") ? text : `0${text}`) : (code === "f" || code === "D" || code === "R") && nonzero ? `0x${text}` : text;
    if (signed && !text.startsWith("-") && (flags.includes("+") || flags.includes(" "))) text = `${flags.includes("+") ? "+" : " "}${text}`;
  }
  if (epoch && precision) {
    const decimal = text.indexOf(".");
    const integerWidth = width > precision + 2 && !flags.includes("-") ? width - precision - 1 : 0;
    const integer = formatField(text.slice(0, decimal), code, flags, integerWidth, undefined, true, false);
    const trailingWidth = integer.length < width && 1 < width - integer.length
      ? Math.abs(width - integer.length - 1 - precision) : 0;
    return concatBytes([integer, syncStatEncoder.encode(text.slice(decimal)), allocSpaces(trailingWidth)]);
  }
  const encoded = syncStatEncoder.encode(text);
  const bytes = !numeric && precision !== undefined ? encoded.subarray(0, precision) : encoded;
  const padding = Math.max(0, width - bytes.length);
  if (flags.includes("-")) return concatBytes([bytes, allocSpaces(padding)]);
  if (numeric && flags.includes("0") && (epoch || precision === undefined) && padding) {
    const prefix = /^[+ -]|^0x/u.exec(text)?.[0] ?? "";
    return syncStatEncoder.encode(prefix + "0".repeat(padding) + text.slice(prefix.length));
  }
  return concatBytes([allocSpaces(padding), bytes]);
}

async function render(context: CommandContext, path: string, name: string, stat: FuseStat, format: Uint8Array, escapes: boolean, limit: number, filesystem: StatFileSystem | undefined, defaultFormat: boolean, bsd: boolean, quotingStyle: string, timeFormat: string | undefined, fileNumber: number) {
  const chunks: Uint8Array[] = [];
  const batch: Uint8Array[] = [];
  let zone: TimeZone | undefined;
  let exitCode = 0;
  let bytes = 0;
  const append = (text: string | Uint8Array) => {
    const chunk = typeof text === "string" ? syncStatEncoder.encode(text) : text;
    bytes += chunk.byteLength;
    if (bytes > limit) throw new FsError("EFBIG", { message: "stat format output limit exceeded" });
    if (chunk.length >= 4096) {
      if (batch.length) { chunks.push(concatBytes(batch)); batch.length = 0; }
      chunks.push(chunk);
    } else {
      batch.push(chunk);
      if (batch.length === 256) { chunks.push(concatBytes(batch)); batch.length = 0; }
    }
  };
  for (let index = 0; index < format.length;) {
    context.signal.throwIfAborted();
    if (escapes && format[index] === 92) {
      const named: Record<string, string> = { a: "\x07", b: "\b", e: "\x1b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", "\\": "\\", "\"": "\"" };
      const code = String.fromCharCode(format[index + 1] ?? 0);
      if (Object.hasOwn(named, code)) {
        append(named[code]!);
        index += 2;
        continue;
      }
      const radix = code === "x" ? 16 : 8;
      const start = index + (radix === 16 ? 2 : 1);
      const end = Math.min(format.length, start + (radix === 16 ? 2 : 3));
      let offset = start;
      let value = 0;
      while (offset < end) {
        const digit = "0123456789abcdef".indexOf(String.fromCharCode(format[offset]!).toLowerCase());
        if (digit < 0 || digit >= radix) break;
        value = value * radix + digit;
        offset++;
      }
      if (offset === start) {
        const trailing = index + 1 === format.length;
        const literal = format.subarray(index + (trailing ? 0 : 1), index + 2);
        const warning = trailing ? syncStatEncoder.encode("stat: warning: backslash at end of format\n") : concatBytes([
          syncStatEncoder.encode("stat: warning: unrecognized escape '\\"), literal, Uint8Array.of(39, 10),
        ]);
        await writeBytes(context.stderr, warning, context.signal);
        append(literal);
        index += trailing ? 1 : 2;
        continue;
      }
      append(Uint8Array.of(value));
      index = offset;
      continue;
    }
    if (format[index] !== 37 || !bsd && index + 1 === format.length) {
      const start = index;
      do {
        index++;
      } while (index < format.length && index - start < 4096 && format[index] !== 37 && (!escapes || format[index] !== 92));
      append(format.subarray(start, index));
      continue;
    }
    const parsed = directive(format, index, bsd);
    index += parsed.length;
    const { code, flags } = parsed;
    const width = Number(parsed.width || 0);
    if (!Number.isSafeInteger(width) || width > limit) throw new FsError("EFBIG", { message: "stat format width limit exceeded" });
    const epochCode = !filesystem && ["X", "Y", "Z", "W"].includes(code);
    const precision = parsed.precision === undefined ? undefined : Number(parsed.precision || (epochCode ? 9 : 0));
    if (precision !== undefined && (!Number.isSafeInteger(precision) || precision > limit)) throw new FsError("EFBIG", { message: "stat format precision limit exceeded" });
    if (code === "%" && parsed.length !== 2) throw new UsageError("invalid stat format directive");
    if (bsd) {
      const field = await bsdField(context, path, name, stat, parsed, precision, timeFormat, fileNumber, limit);
      append(formatField(field.text, field.code, flags, width, parsed.output === "F" ? undefined : precision, field.numeric, false, field.signed));
      continue;
    }
    if (filesystem) {
      let text: string;
      let numeric = false;
      const hexadecimal = code === "i" || code === "t";
      if (code === "n") text = name;
      else if (code === "%") text = "%";
      else if (code === "T") {
        const type = filesystem.typeName ?? stat.filesystemType;
        if (type !== undefined && (typeof type !== "string" || type.length === 0)) throw new FsError("EIO", { syscall: "stat", message: "invalid filesystem type" });
        text = type ?? "?";
      } else {
        const fields: Record<string, number | bigint | undefined> = {
          a: filesystem.bavail, b: filesystem.blocks, c: filesystem.files, d: filesystem.ffree,
          f: filesystem.bfree, i: filesystem.fsid, l: filesystem.namelen, s: filesystem.bsize,
          S: filesystem.frsize, t: filesystem.type,
        };
        if (!Object.hasOwn(fields, code)) { append("?"); continue; }
        const value = fields[code];
        if (value !== undefined && typeof value !== "bigint" && !Number.isSafeInteger(value)) throw new FsError("EIO", { syscall: "stat", message: `invalid filesystem stat field: %${code}` });
        text = value === undefined ? "?" : value.toString(hexadecimal ? 16 : 10);
        numeric = value !== undefined;
      }
      append(formatField(text, hexadecimal ? "D" : "", flags, width, precision, numeric, false, ["a", "b", "d", "f"].includes(code)));
      continue;
    }
    let text: string;
    let linkText: string | undefined;
    let numeric = false;
    if (["a", "A", "f"].includes(code)) available(stat.mode, "mode");
    const times: Record<string, bigint | undefined> = { X: stat.atimeNs, Y: stat.mtimeNs, Z: stat.ctimeNs, W: stat.birthtimeNs };
    if (Object.hasOwn(times, code)) {
      const value = times[code] ?? (code === "W" ? 0n : undefined);
      text = defaultFormat && value === undefined ? "?" : epoch(available(value, code), precision ?? 0);
      numeric = text !== "?";
    }
    else if (code === "n") text = name;
    else if (code === "N") {
      text = quoted(name, quotingStyle, context.env);
      if (stat.type === "symlink") {
        linkText = quoted(await readlinkFusePath(context.fs, path, { signal: context.signal }), quotingStyle, context.env);
      }
    } else if (code === "%") text = "%";
    else if (code === "A") text = permissionString(available(stat.mode, "mode"), stat.type);
    else if (code === "U" || code === "G") {
      const id = code === "U" ? stat.uid : stat.gid;
      text = defaultFormat && id === undefined ? "?" : available(id, code) === 0 ? "root" : String(id);
    }
    else if (code === "m") text = "/";
    else if (code === "C") {
      text = "?";
      await diagnostic(context, new FsError("ENOTSUP", { path: name, message: "filesystem does not expose a security context" }));
      exitCode = 1;
    } else if (["r", "R", "Hd", "Ld", "Hr", "Lr"].includes(code)) {
      const value = deviceField(stat, code);
      text = defaultFormat && value === undefined ? "?" : available(value, code).toString(code === "R" ? 16 : 10);
      numeric = text !== "?";
    }
    else if (code === "F") text = {
      directory: "directory", symlink: "symbolic link", character: "character special file",
      fifo: "fifo", socket: "socket", file: stat.size === 0n ? "regular empty file" : "regular file",
    }[stat.type];
    else if (["x", "y", "z", "w"].includes(code)) {
      const value = times[code.toUpperCase()];
      text = value === undefined && (defaultFormat || code === "w") ? (code === "w" ? "-" : "?")
        : timestamp(available(value, code), zone ??= new TimeZone(context.env.TZ ?? "UTC"));
    } else {
      const fields: Record<string, number | bigint | undefined> = { s: stat.size, a: stat.mode === undefined ? undefined : stat.mode & 0o7777, f: stat.mode, i: stat.ino, h: stat.nlink, u: stat.uid, g: stat.gid, d: stat.dev, D: stat.dev,
        B: 512, b: stat.allocatedBytes === undefined ? undefined : (stat.allocatedBytes + 511n) / 512n,
        o: stat.ioBlockSize, t: stat.rdevMajor, T: stat.rdevMinor };
      if (!Object.hasOwn(fields, code)) { append("?"); continue; }
      const value = fields[code];
      text = defaultFormat && value === undefined ? "?" : available(value, code).toString(code === "a" ? 8 : ["f", "D", "t", "T"].includes(code) ? 16 : 10);
      numeric = text !== "?";
    }
    append(formatField(text, code, flags, width, precision, numeric, epochCode));
    if (linkText !== undefined) {
      append(" -> ");
      append(formatField(linkText, code, flags, width, precision, false, false));
    }
  }
  if (batch.length) chunks.push(concatBytes(batch));
  return { bytes: concatBytes(chunks), exitCode };
}

export function createStatCommand(configuration: StatCommandsOptions = {}) {
  const configured = settings(configuration);
  return metadataCommand("stat", async (context, budget) => {
    const parsed = parse(getCommandArguments(context));
    if (parsed.information) {
      await budget.output(gnuInformationSync("stat", [parsed.information])!);
      return { exitCode: 0 };
    }
    if (parsed.cached !== "default") throw new FsError("ENOTSUP", {
      message: `filesystem does not support metadata cache control (--cached=${parsed.cached})`,
    });
    let exitCode = 0;
    for (const [fileIndex, name] of parsed.paths.entries()) {
      await budget.step();
      let inspected = false;
      try {
        const path = pathOf(context, name);
        let stat: FuseStat;
        let filesystem: StatFileSystem | undefined = parsed.filesystem ? {} : undefined;
        if (parsed.filesystem && configuration.statfs) {
          const entry = await resolveFusePath(context.fs, path, { signal: context.signal, followFinal: true });
          try {
            stat = entry.attr;
            filesystem = await configuration.statfs(new TextDecoder("utf-8", { fatal: true }).decode(entry.canonicalPath.bytes()), context);
            context.signal.throwIfAborted();
          } finally { await entry.forget(); }
        } else stat = await statFusePath(context.fs, path, { signal: context.signal, followFinal: parsed.follow || parsed.filesystem });
        inspected = true;
        const terse = parsed.terse && parsed.format === undefined;
        const format = parsed.format ?? syncStatEncoder.encode(parsed.filesystem ? (terse
          ? "%n %i %l %t %s %S %b %f %a %c %d"
          : '  File: "%n"\n    ID: %-8i Namelen: %-7l Type: %T\nBlock size: %-10s Fundamental block size: %S\nBlocks: Total: %-10b Free: %-10f Available: %a\nInodes: Total: %-10c Free: %d') : terse
          ? "%n %s %b %f %u %g %D %i %h %t %T %X %Y %Z %W %o"
          : "  File: %N\n  Size: %-10s\tBlocks: %-10b IO Block: %-6o %F\nDevice: %Hd,%Ld\tInode: %-10i  Links: "
            + (stat.type === "character" ? "%-5h Device type: %Hr,%Lr" : "%h")
            + "\nAccess: (%04a/%A)  Uid: (%5u/%8U)   Gid: (%5g/%8G)\nAccess: %x\nModify: %y\nChange: %z\n Birth: %w");
        const quotingStyle = parsed.format === undefined ? "literal" : context.env.QUOTING_STYLE ?? "shell-escape-always";
        const text = await render(context, path, name, stat, format, parsed.printf, configured.limits.maxOutputBytes, filesystem, parsed.format === undefined, parsed.bsd, quotingStyle, parsed.timeFormat, fileIndex + 1);
        await budget.output(parsed.printf || !parsed.newline ? text.bytes : concatBytes([text.bytes, Uint8Array.of(10)]));
        if (text.exitCode) exitCode = text.exitCode;
      } catch (error) {
        context.signal.throwIfAborted();
        if (codeOf(error) === "EFBIG") throw error;
        if (!parsed.quiet || inspected) await diagnostic(context, error);
        exitCode = 1;
      }
    }
    return { exitCode };
  }, configured.limits);
}
