import { readFuseTree, type FuseTreeNode, readlinkFusePath, realpathFusePath, resolveFusePath, statFuseChildren, statFusePath, toFsError, validatePath, type FuseInode } from "@poe-code/safe-fs/runtime-core";
import { FsError, joinPath, type CommandDefinition, type DirectoryEntry, type FuseStat, type VirtualShellPlugin } from "safe-bash-contracts";
import { yieldTurn } from "safe-bash-contracts/yield";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { escapeText, quoteShellOperand } from "safe-bash-contracts/escaping";
import { builtInDirectContextExecutors, codeOf, define, diagnostic, eachOperand, options, output, pathOf, UsageError } from "safe-bash-io-engine/internal";
import { maybeStat, childOperand } from "safe-bash-io-engine/commands/filesystem-operands";
import { admitFilesystemModes, filesystemCommandRequirements } from "safe-bash-io-engine/commands/filesystem-requirements";
import { createDirectoryReader } from "safe-bash-io-engine/commands/directory-admission";
import { compilePattern } from "safe-bash-io-engine/shell/pattern";
import { portableWidth } from "safe-bash-command-fold";
import { TimeZone } from "safe-bash-calendar-engine/time-env/calendar";
import { DateFormatMemory, formatDate } from "safe-bash-calendar-engine/time-env/format";
import { settings, type TimeEnvLimits } from "safe-bash-calendar-engine/time-env/shared";
import { ListingMemory } from "./listing-memory.js";

export interface LsLimits extends Pick<TimeEnvLimits, "maxOutputBytes" | "maxFormatWidth"> {
  readonly maxDirectoryEntries: number;
  readonly maxRecursiveDirectoryDepth: number;
}

export interface LsCommandsOptions {
  readonly replace?: boolean;
  readonly limits?: Partial<LsLimits>;
}

const quotingStyles = ["literal", "shell", "shell-always", "shell-escape", "shell-escape-always", "c", "c-maybe", "escape", "locale", "clocale"] as const;

function modeText(stat: FuseStat | Pick<DirectoryEntry, "type">): string {
  let text = stat.type === "directory" ? "d" : stat.type === "symlink" ? "l" : stat.type === "character" ? "c" : stat.type === "fifo" ? "p" : stat.type === "socket" ? "s" : "-";
  if (!("size" in stat)) return text + "?????????";
  if (stat.mode === undefined) throw new FsError("ENOTSUP", { message: "file mode unavailable" });
  for (const shift of [6, 3, 0]) {
    const mode = stat.mode >> shift;
    text += (mode & 4 ? "r" : "-") + (mode & 2 ? "w" : "-") + (mode & 1 ? "x" : "-");
  }
  if (stat.mode & 0o4000) text = text.slice(0, 3) + (stat.mode & 0o100 ? "s" : "S") + text.slice(4);
  if (stat.mode & 0o2000) text = text.slice(0, 6) + (stat.mode & 0o010 ? "s" : "S") + text.slice(7);
  if (stat.mode & 0o1000) text = text.slice(0, 9) + (stat.mode & 0o001 ? "t" : "T");
  return text;
}

export function createLsCommand(configuration: LsCommandsOptions = {}): CommandDefinition {
  const maxRecursiveDirectoryDepth = configuration.limits?.maxRecursiveDirectoryDepth ?? Infinity;
  if (maxRecursiveDirectoryDepth !== Infinity && (!Number.isSafeInteger(maxRecursiveDirectoryDepth) || maxRecursiveDirectoryDepth < 0)) {
    throw new RangeError("maxRecursiveDirectoryDepth must be a nonnegative safe integer or Infinity");
  }
  const readDirectory = createDirectoryReader(configuration.limits?.maxDirectoryEntries);
  const timeLimits = settings({ limits: {
    maxOutputBytes: configuration.limits?.maxOutputBytes ?? Infinity,
    maxFormatWidth: Math.min(configuration.limits?.maxFormatWidth ?? Infinity, configuration.limits?.maxOutputBytes ?? Infinity),
  } }).limits;
  const definition = define("ls", async context => {
    using operandMemory = new ListingMemory(context.memoryBudget);
    // Normalized short flags, parsed operands/options, and their array/map slots.
    let argumentBytes = 0;
    for (const argument of context.args) {
      context.checkBudget?.();
      argumentBytes += 128 + argument.length * 128;
    }
    operandMemory.reserve(argumentBytes);
    const encoder = new TextEncoder();
    let outputBytes = 0;
    const emit = async (text: string): Promise<void> => {
      context.signal.throwIfAborted();
      context.checkBudget?.();
      using memory = new ListingMemory(context.memoryBudget);
      // UTF-8 needs at most three bytes per UTF-16 code unit.
      memory.reserve(text.length * 3);
      const bytes = encoder.encode(text);
      outputBytes += bytes.length;
      if (outputBytes > timeLimits.maxOutputBytes) {
        throw new FsError("EFBIG", { message: `ls output limit exceeded (${timeLimits.maxOutputBytes})` });
      }
      await output(context, bytes);
    };
    const now = Date.now();
    let hidden: "none" | "all" | "almost-all" = "none";
    let dereference: "default" | "all" | "operands" | "operand-directories" = "default";
    let sort: "name" | "time" | "size" | "none" | "extension" | "version" | "width" | undefined;
    let timeKey: "mtimeNs" | "atimeNs" | "ctimeNs" = "mtimeNs";
    let timeStyle = "locale";
    let indicator: "none" | "slash" | "file-type" | "classify" = "none";
    let quotingStyle: typeof quotingStyles[number] = "literal";
    let groupDirectoriesFirst = false;
    let layout: "single-column" | "long" | "commas" | "vertical" | "horizontal" = "single-column";
    let showOwner = true;
    let showGroup = true;
    let width = 80;
    const selectWidth = (selection: string | undefined): void => {
      if (selection === undefined) throw new UsageError("option requires an argument -- 'w'");
      if (!selection || !Array.from(selection).every(char => { context.checkBudget?.(); return char >= "0" && char <= "9"; }) || !Number.isSafeInteger(Number(selection))) {
        throw new UsageError(`invalid line width: '${selection}'`);
      }
      width = Number(selection);
    };
    let ended = false;
    const args: string[] = [];
    for (let index = 0; index < context.args.length; index++) {
      context.checkBudget?.();
      const argument = context.args[index]!;
      if (!ended && (argument === "--ignore" || argument === "--hide" || argument === "--indicator-style")) {
        const pattern = context.args[++index];
        if (pattern === undefined) throw new UsageError(`option '${argument}' requires an argument`);
        args.push(`${argument}=${pattern}`);
        continue;
      }
      if (!ended && (argument === "--time-style" || argument.startsWith("--time-style="))) {
        const selection = argument === "--time-style" ? context.args[++index] : argument.slice(13);
        if (selection === undefined) throw new UsageError("option '--time-style' requires an argument");
        timeStyle = selection;
        continue;
      }
      if (!ended && argument === "--full-time") {
        timeStyle = "full-iso";
        layout = "long";
        continue;
      }
      if (!ended && argument === "--group-directories-first") {
        groupDirectoriesFirst = true;
        continue;
      }
      if (!ended && (argument === "--width" || argument.startsWith("--width="))) {
        selectWidth(argument === "--width" ? context.args[++index] : argument.slice(8));
        continue;
      }
      if (!ended && (argument === "--format" || argument.startsWith("--format="))) {
        const selection = argument === "--format" ? context.args[++index] : argument.slice(9);
        if (selection === undefined) throw new UsageError("option '--format' requires an argument");
        const formats = { across: "horizontal", commas: "commas", horizontal: "horizontal", long: "long", "single-column": "single-column", verbose: "long", vertical: "vertical" } as const;
        const matches = Object.keys(formats).filter(name => name.startsWith(selection));
        const name = Object.hasOwn(formats, selection) ? selection : matches.length === 1 ? matches[0] : undefined;
        if (name === undefined) throw new UsageError(`invalid argument '${selection}' for '--format'`);
        layout = formats[name as keyof typeof formats];
        continue;
      }
      if (!ended && (argument === "--color" || argument === "--colour" || argument.startsWith("--color=") || argument.startsWith("--colour="))) {
        const equals = argument.indexOf("=");
        const selection = equals < 0 ? "always" : argument.slice(equals + 1);
        if (selection !== "never" && selection !== "auto" && selection !== "always") {
          throw new UsageError(`invalid argument '${selection}' for '--color'`);
        }
        // Listings use plain text even when callers request terminal colors.
        continue;
      }
      if (!ended && (argument === "--time" || argument.startsWith("--time="))) {
        const selection = argument === "--time" ? context.args[++index] : argument.slice(7);
        if (selection === undefined) throw new UsageError("option '--time' requires an argument");
        const aliases = { mtime: "mtimeNs", modification: "mtimeNs", atime: "atimeNs", access: "atimeNs", use: "atimeNs", ctime: "ctimeNs", status: "ctimeNs" } as const;
        const matches = Object.keys(aliases).filter(alias => alias.startsWith(selection));
        const alias = Object.hasOwn(aliases, selection) ? selection : matches.length === 1 ? matches[0] : undefined;
        if (alias === undefined) throw new UsageError(`invalid argument '${selection}' for '--time'`);
        timeKey = aliases[alias as keyof typeof aliases];
        continue;
      }
      if (!ended && (argument === "--sort" || argument.startsWith("--sort="))) {
        const selection = argument === "--sort" ? context.args[++index] : argument.slice(7);
        if (selection !== "time" && selection !== "size" && selection !== "none" && selection !== "name" && selection !== "extension" && selection !== "version" && selection !== "width") {
          throw new UsageError("--sort requires 'time' or 'size'");
        }
        sort = selection;
        if (selection === "time") args.push("-t");
        else if (selection === "size") args.push("-S");
        else if (selection === "none") args.push("-U");
        else if (selection === "extension") args.push("-X");
        else if (selection === "version") args.push("-v");
        continue;
      }
      if (!ended && argument === "--ignore-backups") { args.push("-B"); continue; }
      if (argument === "--") ended = true;
      if (!ended && argument.startsWith("-") && !argument.startsWith("--") && argument !== "-") {
        for (let offset = 1; offset < argument.length; offset++) {
          context.checkBudget?.();
          const flag = argument[offset]!;
          if (flag === "w") { selectWidth(argument.slice(offset + 1) || context.args[++index]); break; }
          if (flag === "I") {
            const pattern = argument.slice(offset + 1) || context.args[++index];
            if (pattern === undefined) throw new UsageError("option requires an argument -- 'I'");
            args.push(`--ignore=${pattern}`);
            break;
          }
          if (flag === "l" || flag === "n") layout = "long";
          else if (flag === "g") { layout = "long"; showOwner = false; }
          else if (flag === "o") { layout = "long"; showGroup = false; }
          else if (flag === "G") showGroup = false;
          else if (flag === "1") { if (layout !== "long") layout = "single-column"; }
          else if (flag === "m") layout = "commas";
          else if (flag === "x") layout = "horizontal";
          else if (flag === "C") layout = "vertical";
          else args.push(`-${flag}`);
          if (flag === "t") sort = "time";
          else if (flag === "c") timeKey = "ctimeNs";
          else if (flag === "u") timeKey = "atimeNs";
          else if (flag === "S") sort = "size";
          else if (flag === "U") sort = "none";
          else if (flag === "f") { sort = "none"; hidden = "all"; }
          else if (flag === "X") sort = "extension";
          else if (flag === "v") sort = "version";
        }
      } else args.push(argument);
    }
    const parsed = options(args, "aAl1dFprRLHhtSQcuiUfXvBbN", { "show-control-chars": false, author: false, inode: "i", "quote-name": "Q", escape: "b", literal: "N", "quoting-style": "quoting-style:", all: "a", "almost-all": "A", directory: "d", classify: "classify::", "file-type": false, "indicator-style": "indicator-style:", reverse: "r", recursive: "R", dereference: "L", "dereference-command-line": "H", "dereference-command-line-symlink-to-dir": false, ignore: "ignore:", hide: "hide:", "human-readable": "h", "ignore-backups": "B" }, false, undefined, undefined, (key, selection) => {
      if (key === "classify") {
        const modes = { always: "always", yes: "always", force: "always", never: "never", no: "never", none: "never", auto: "auto", tty: "auto", "if-tty": "auto" } as const;
        const matches = Object.entries(modes).filter(([name]) => name.startsWith(selection ?? "always"));
        const kinds = new Set(matches.map(([, mode]) => mode));
        if (kinds.size !== 1) throw new UsageError(`${kinds.size ? "ambiguous" : "invalid"} argument '${selection}' for '--classify'`);
        // A nonterminal auto/never leaves any earlier indicator selection intact.
        if (kinds.has("always")) indicator = "classify";
      }
      else if (key === "F") indicator = "classify";
      else if (key === "p") indicator = "slash";
      else if (key === "file-type") indicator = "file-type";
      else if (key === "indicator-style") {
        const styles = ["none", "slash", "file-type", "classify"] as const;
        const matches = styles.filter(style => style.startsWith(selection!));
        if (matches.length !== 1) {
          throw new PublicDiagnostic(`${matches.length ? "ambiguous" : "invalid"} argument '${selection}' for '--indicator-style'\nValid arguments are:\n${styles.map(style => `  - '${style}'`).join("\n")}\nTry 'ls --help' for more information.`);
        }
        indicator = matches[0]!;
      }
      if (key === "L") dereference = "all";
      else if (key === "H") dereference = "operands";
      else if (key === "dereference-command-line-symlink-to-dir") dereference = "operand-directories";
      if (key === "Q") quotingStyle = "c";
      else if (key === "b") quotingStyle = "escape";
      else if (key === "N") quotingStyle = "literal";
      else if (key === "quoting-style") {
        const matches = quotingStyles.filter(style => style === selection);
        const candidates = matches.length ? matches : quotingStyles.filter(style => selection && style.startsWith(selection));
        if (candidates.length !== 1) throw new UsageError(`invalid argument '${selection}' for '--quoting-style'`);
        quotingStyle = candidates[0]!;
      }
      if (key === "f") hidden = "all";
      if (key === "a") hidden = "all";
      else if (key === "A") hidden = "almost-all";
    });
    const ignored: { match: Awaited<ReturnType<typeof compilePattern>>; dot: boolean }[] = [];
    const patternWork = { signal: context.signal, remaining: Infinity, exhausted(): never { throw new UsageError("pattern work limit exceeded"); } };
    for (const pattern of [...parsed.values.get("ignore") ?? [], ...(hidden === "none" ? parsed.values.get("hide") ?? [] : [])]) {
      context.checkBudget?.();
      ignored.push({ match: await compilePattern(pattern, patternWork), dot: pattern.startsWith(".") || pattern.startsWith("\\.") });
    }
    if (layout === "long") parsed.flags.add("l");
    let timeFormats = ["%b %e %_5Y", "%b %e %H:%M"];
    if (parsed.flags.has("l")) {
      if (timeStyle.startsWith("+")) {
        timeFormats = timeStyle.slice(1).split("\n");
        if (timeFormats.length > 2) throw new UsageError("invalid time style format: expected at most one newline");
      } else {
        const styles = ["full-iso", "long-iso", "iso", "locale"];
        const matches = styles.filter(style => style.startsWith(timeStyle));
        if (matches.length !== 1) throw new UsageError(`${matches.length ? "ambiguous" : "invalid"} argument '${timeStyle}' for '--time-style'`);
        if (matches[0] === "full-iso") timeFormats = ["%Y-%m-%d %H:%M:%S.%N %z"];
        else if (matches[0] === "long-iso") timeFormats = ["%Y-%m-%d %H:%M"];
        else if (matches[0] === "iso") timeFormats = ["%Y-%m-%d ", "%m-%d %H:%M"];
      }
    }
    const timeZone = parsed.flags.has("l") ? new TimeZone((Object.hasOwn(context.env, "TZ") ? context.env.TZ : undefined) ?? "UTC") : undefined;
    sort ??= timeKey !== "mtimeNs" && !parsed.flags.has("l") ? "time" : "name";
    const locale = (context.env.LC_ALL || context.env.LC_CTYPE || context.env.LANG || "C").toLowerCase();
    const utf8 = locale.includes("utf-8") || locale.includes("utf8");
    const nonprintable = (character: string): boolean => {
      const point = character.codePointAt(0)!;
      return point < 32 || point >= 127 && (!utf8 || point <= 159 || point === 0x2028 || point === 0x2029);
    };
    const formatName = (name: string, memory: ListingMemory): string => {
      // Octal UTF-8 escapes need at most 12 characters per code unit. Include
      // overlapping quote transforms, character arrays, and string headers.
      memory.reserve(128 + name.length * 64);
      context.checkBudget?.();
      if (quotingStyle === "literal") return name;
      if (quotingStyle.startsWith("shell")) {
        const escaped = quotingStyle.startsWith("shell-escape");
        const special = [...name].some(character => " \t\n\r\"'`$&*;<>?[\\]^|=(){}!".includes(character)
          || escaped && nonprintable(character));
        if (!quotingStyle.endsWith("always") && name && !special && !"#~".includes(name[0]!)) return name;
        if (escaped) return quoteShellOperand(name, utf8);
        if (name.includes("'") && !["$", "`", "\\", '"'].some(character => name.includes(character))) return `"${name}"`;
        return "'" + name.split("'").join("'\\''") + "'";
      }
      if (quotingStyle === "c-maybe" && ![...name].some(character => character === '"' || nonprintable(character))) return name;
      let open = '"', close = '"';
      if (quotingStyle === "escape") open = close = "";
      else if (quotingStyle === "locale" || quotingStyle === "clocale") {
        open = utf8 ? "‘" : quotingStyle === "locale" ? "'" : '"';
        close = utf8 ? "’" : open;
      }
      let quoted = open;
      for (const character of name) {
        context.checkBudget?.();
        if (character === "\\" || character === close || quotingStyle === "escape" && character === " ") quoted += "\\" + character;
        else if (character === "\x07") quoted += "\\a";
        else quoted += nonprintable(character) ? escapeText(character, "display") : character;
      }
      return quoted + close;
    };
    const operands = parsed.operands.length ? parsed.operands : ["."];
    interface ListingEntry { path: string; display: string; stat: FuseStat | Pick<DirectoryEntry, "type">; width?: number }
    let outputWritten = false;
    const inspect = async (path: string, display: string, operand = false, parent?: FuseInode): Promise<ListingEntry> => {
      context.checkBudget?.();
      admitFilesystemModes(context, "ls", ["entry"]);
      if (parent !== undefined) validatePath(path, context.fs.pathLimits);
      // Parent-relative inspection never follows links: absolute targets and ..
      // must retain the original filesystem view, including mount boundaries.
      let stat = await statFusePath(context.fs, parent === undefined ? path : display, {
        signal: context.signal, followFinal: parent === undefined && (dereference === "all" || operand && dereference === "operands"),
        ...(parent === undefined ? {} : { root: parent }),
      }).catch(error => {
        if (parent !== undefined && error instanceof FsError && error.path === display
          && error.cause instanceof FsError && error.cause.path === undefined) {
          const annotated = toFsError(error.cause, { path });
          annotated.message = `${error.cause.message} '${path}'`;
          throw annotated;
        }
        throw error;
      });
      if (parent !== undefined && stat.type === "symlink" && dereference === "all") {
        stat = await statFusePath(context.fs, path, { signal: context.signal });
      }
      context.signal.throwIfAborted();
      if (operand && stat.type === "symlink" && (dereference === "operand-directories" || dereference === "default" && !parsed.flags.has("d") && !parsed.flags.has("l") && indicator !== "classify")) {
        try {
          const target = await statFusePath(context.fs, path, { signal: context.signal });
          if (target.type === "directory") stat = target;
        } catch (error) { context.signal.throwIfAborted(); if (codeOf(error) !== "ENOENT" && codeOf(error) !== "ENOTDIR" && codeOf(error) !== "ELOOP") throw error; }
        context.signal.throwIfAborted();
      }
      return { path, display, stat };
    };
    const order = async (entries: ListingEntry[], lexical = false): Promise<void> => {
      await yieldTurn(context.signal);
      context.checkBudget?.();
      if (sort === "none") return;
      if (sort === "width") {
        let characters = 0;
        for (const entry of entries) {
          context.checkBudget?.();
          context.signal.throwIfAborted();
          using memory = new ListingMemory(context.memoryBudget);
          let cells = 0;
          for (const character of formatName(entry.display, memory)) {
            if (characters++ % 128 === 0) {
              await yieldTurn(context.signal);
              if (characters > 1) context.checkBudget?.();
            }
            const point = character.codePointAt(0)!;
            // C treats non-ASCII UTF-8 bytes as individual invalid characters.
            cells += utf8 ? Math.max(0, portableWidth(point))
              : point < 32 || point === 127 ? 0 : point < 128 ? 1 : encoder.encode(character).length;
          }
          entry.width = cells;
        }
      }
      if (sort !== "name" || !lexical) entries.sort((left, right) => {
        context.signal.throwIfAborted();
        context.checkBudget?.();
        if (sort === "width") {
          const difference = left.width! - right.width!;
          if (difference !== 0) return difference;
        } else if (sort === "time" || sort === "size") {
          const key = sort === "time" ? timeKey : "size";
          const leftValue = "size" in left.stat ? left.stat[key] : 0n;
          const rightValue = "size" in right.stat ? right.stat[key] : 0n;
          if (leftValue === undefined || rightValue === undefined) throw new FsError("ENOTSUP", { message: "file sorting metadata unavailable" });
          if (leftValue > rightValue) return -1;
          if (leftValue < rightValue) return 1;
        } else if (sort === "extension") {
          const extOf = (s: string) => { const dot = s.lastIndexOf("."); return dot >= 0 ? s.slice(dot) : ""; };
          const le = extOf(left.display), re = extOf(right.display);
          if (le !== re) return le < re ? -1 : 1;
        } else if (sort === "version") {
          const cmp = left.display.localeCompare(right.display, undefined, { numeric: true });
          if (cmp !== 0) return cmp;
        }
        return left.display < right.display ? -1 : left.display > right.display ? 1 : 0;
      });
      if (parsed.flags.has("r")) entries.reverse();
      if (groupDirectoriesFirst) entries.sort((left, right) => {
        context.signal.throwIfAborted();
        context.checkBudget?.();
        return left.stat.type === "directory" ? (right.stat.type === "directory" ? 0 : -1) : right.stat.type === "directory" ? 1 : 0;
      });
      await yieldTurn(context.signal);
    };
    const humanSize = (size: bigint, path: string): string => {
      if (typeof size !== "bigint" || size < 0n) throw new FsError("EINVAL", { path, message: "human-readable size must be a nonnegative integer" });
      if (size < 1024) return String(size);
      const bytes = size;
      const units = "KMGTPEZY";
      let unit = 0;
      let scale = 1024n;
      while (unit < units.length - 1 && bytes > 1023n * scale) { scale *= 1024n; unit++; }
      const tenths = (bytes * 10n + scale - 1n) / scale;
      return (tenths < 100n ? `${tenths / 10n}.${tenths % 10n}` : String((bytes + scale - 1n) / scale)) + units[unit]!;
    };
    const suffixFor = (stat: ListingEntry["stat"]): string => {
      if (stat.type === "directory" && indicator !== "none") return "/";
      if ((indicator === "file-type" || indicator === "classify") && stat.type === "symlink") return "@";
      if (indicator === "file-type" || indicator === "classify") {
        if (stat.type === "fifo") return "|";
        if (stat.type === "socket") return "=";
      }
      if (indicator === "classify" && stat.type === "file" && "size" in stat) {
        if (!("mode" in stat) || stat.mode === undefined) throw new Error("ls file classification requires file stats");
        if (stat.mode & 0o111) return "*";
      }
      return "";
    };
    const render = async ({ path, display, stat }: ListingEntry): Promise<void> => {
      context.checkBudget?.();
      using rendering = new ListingMemory(context.memoryBudget);
      // Name/metadata fields and the assembled UTF-16 output line coexist.
      rendering.reserve(512 + display.length * 32);
      let suffix = suffixFor(stat);
      const inode = parsed.flags.has("i") ? `${"ino" in stat ? stat.ino ?? "?" : "?"} ` : "";
      if (parsed.flags.has("l") && !("size" in stat)) {
        await emit(`${inode}${modeText(stat)} ?${showOwner ? " ?" : ""}${showGroup ? " ?" : ""}${parsed.flags.has("author") ? " ?" : ""} ? ? ${formatName(display, rendering)}${suffix}\n`);
      } else if (parsed.flags.has("l") && "size" in stat) {
        let size = parsed.flags.has("h") ? humanSize(stat.size, path) : String(stat.size);
        // GNU ls uses half an average Gregorian year to classify recent times.
        if (stat[timeKey] === undefined) throw new FsError("ENOTSUP", { path, message: "timestamp unavailable" });
        const recent = stat[timeKey]! > BigInt(now - 15_778_476_000) * 1_000_000n && stat[timeKey]! <= BigInt(now) * 1_000_000n;
        using memory = new DateFormatMemory(context.memoryBudget);
        const date = formatDate(timeFormats[recent && timeFormats.length === 2 ? 1 : 0]!,
          stat[timeKey]!, timeZone!, timeLimits, "C", undefined, context.checkBudget, memory).slice(0, -1);
        rendering.reserve(date.length * 2);
        let target = "";
        if (stat.type === "symlink") {
          admitFilesystemModes(context, "ls", ["link"]);
          const link = await readlinkFusePath(context.fs, path, { signal: context.signal });
          const targetStat = indicator === "none" || indicator === "slash" ? undefined : await maybeStat(context, path).catch(error => {
            context.signal.throwIfAborted();
            if (codeOf(error) === "ENOTDIR" || codeOf(error) === "ELOOP") return undefined;
            throw error;
          });
          suffix = "";
          rendering.reserve(64 + link.length * 32);
          target = ` -> ${formatName(link, rendering)}${targetStat ? suffixFor(targetStat) : ""}`;
        }
        if (stat.type === "character") {
          for (const number of [stat.rdevMajor, stat.rdevMinor]) {
            if (number !== undefined && number < 0n) {
              throw new FsError("EIO", { path, message: "invalid device number" });
            }
          }
          size = `${stat.rdevMajor ?? "?"}, ${stat.rdevMinor ?? "?"}`;
        }
        await emit(`${inode}${modeText(stat)} ${stat.nlink ?? 1}${showOwner ? ` ${stat.uid ?? 0}` : ""}${showGroup ? ` ${stat.gid ?? 0}` : ""}${parsed.flags.has("author") ? ` ${stat.uid ?? 0}` : ""} ${size} ${date} ${formatName(display, rendering)}${suffix}${target}\n`);
      } else await emit(`${inode}${formatName(display, rendering)}${suffix}\n`);
      outputWritten = true;
    };
    const renderEntries = async (entries: ListingEntry[]): Promise<void> => {
      context.checkBudget?.();
      if (layout === "long" || layout === "single-column") {
        for (const entry of entries) await render(entry);
        return;
      }
      using rendering = new ListingMemory(context.memoryBudget);
      // Names, sorting/column slots, and worst-case line assembly. Padding is
      // bounded by the sum of column maxima, never the requested terminal width.
      let renderBytes = 0;
      for (const entry of entries) {
        context.checkBudget?.();
        renderBytes += 256 + entry.display.length * 64;
      }
      rendering.reserve(renderBytes);
      const names = entries.map(({ display, stat }) => `${parsed.flags.has("i") ? `${"ino" in stat ? stat.ino ?? "?" : "?"} ` : ""}${formatName(display, rendering)}${suffixFor(stat)}`);
      if (layout === "commas") {
        let line = "";
        for (const [index, name] of names.entries()) {
          if (index % 128 === 0) await yieldTurn(context.signal);
          context.checkBudget?.();
          const next = name + (index < names.length - 1 ? "," : "");
          if (line && width && line.length + 1 + next.length > width) {
            await emit(line + "\n");
            line = "";
          }
          line += (line ? " " : "") + next;
        }
        if (line) await emit(line + "\n");
      } else if (names.length) {
        let columns = width ? Math.min(names.length, Math.max(1, Math.floor((width + 2) / 3))) : names.length;
        const widths = Array<number>(columns).fill(0);
        let rows = 0;
        for (; columns > 0; columns--) {
          await yieldTurn(context.signal);
          context.checkBudget?.();
          rows = Math.ceil(names.length / columns);
          widths.length = columns;
          widths.fill(0);
          for (let index = 0; index < names.length; index++) {
            if (index % 128 === 0) await yieldTurn(context.signal);
            context.checkBudget?.();
            const column = layout === "vertical" ? Math.floor(index / rows) : index % columns;
            widths[column] = Math.max(widths[column]!, names[index]!.length);
          }
          if (!width || columns === 1 || widths.reduce((sum, size) => { context.checkBudget?.(); return sum + size; }, 0) + 2 * (columns - 1) <= width) break;
        }
        for (let row = 0; row < rows; row++) {
          let line = "";
          for (let column = 0; column < columns; column++) {
            context.checkBudget?.();
            const index = layout === "vertical" ? column * rows + row : row * columns + column;
            if (index >= names.length) break;
            const name = names[index]!;
            const next = layout === "vertical" ? index + rows : index + 1;
            line += name;
            if (column < columns - 1 && next < names.length) line += " ".repeat(widths[column]! - name.length + 2);
          }
          await emit(line + "\n");
        }
      }
      if (entries.length) outputWritten = true;
    };
    const list = async ({ path, display, stat }: ListingEntry, header: boolean, ancestors = new Set<string>(), tree?: FuseTreeNode): Promise<void> => {
      context.signal.throwIfAborted();
      context.checkBudget?.();
      admitFilesystemModes(context, "ls", ["directory"]);
      const physical = tree ? path : await realpathFusePath(context.fs, path, { signal: context.signal });
      if (ancestors.has(physical)) {
        result.exitCode = 2;
        throw new FsError("ELOOP", { path });
      }
      context.signal.throwIfAborted();
      if (ancestors.size > maxRecursiveDirectoryDepth) {
        throw new FsError("ELOOP", { path, message: `ls directory depth limit exceeded (${maxRecursiveDirectoryDepth})` });
      }
      using memory = new ListingMemory(context.memoryBudget);
      memory.reserve(128 + 2 * (physical.length + display.length));
      ancestors.add(physical);
      try {
        if (header) {
          using rendering = new ListingMemory(context.memoryBudget);
          rendering.reserve(32 + display.length * 32);
          await emit(`${outputWritten ? "\n" : ""}${formatName(display, rendering)}:\n`);
          outputWritten = true;
        }
        if (!context.memoryBudget && !tree && parsed.flags.has("R") && sort !== "none" && dereference !== "all" && path === physical && context.fs.scanTree) {
          const root = await resolveFusePath(context.fs, path, { signal: context.signal });
          try { tree = await readFuseTree(context.fs, root.ino, path, Infinity, { signal: context.signal, stat: true,
            ...(configuration.limits?.maxDirectoryEntries === undefined ? {} : { maxDirectoryEntries: configuration.limits.maxDirectoryEntries }) }); }
          finally { await root.forget(); }
        }
        const scanned = tree ? new Map(tree.children.map(child => { context.checkBudget?.(); return [new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(child.name), child] as const; })) : undefined;
        using listing = scanned ? undefined : await readDirectory(context, path, sort !== "none");
        const entries = scanned ? [...scanned].map(([name, child]) => { context.checkBudget?.(); return { name, type: child.type }; }) : listing!;
        // Maps, filtered name copies, batched metadata, child records, sort
        // workspace, and joined UTF-16 paths remain live through recursion.
        let listingBytes = hidden === "all" ? 2 * (768 + 2 * (path.length + 3)) : 0;
        for (const entry of entries) {
          context.checkBudget?.();
          listingBytes += 768 + 2 * (path.length + entry.name.length + 1);
        }
        memory.reserve(listingBytes);
        const byName = new Map(entries.map(entry => { context.checkBudget?.(); return [entry.name, entry.type] as const; }));
        let names = entries.map(entry => { context.checkBudget?.(); return entry.name; }).filter(name => (hidden !== "none" || !name.startsWith(".")) && (!parsed.flags.has("B") || !name.endsWith("~")));
        if (hidden === "all") for (const name of [".", ".."]) {
          const index = names.findIndex(entry => { context.checkBudget?.(); return entry > name; });
          names.splice(index < 0 ? names.length : index, 0, name);
        }
        if (ignored.length) {
          const selected: string[] = [];
          selection: for (const [index, name] of names.entries()) {
            if (index % 128 === 0) await yieldTurn(context.signal);
            for (const { match, dot } of ignored) {
              context.checkBudget?.();
              if ((!name.startsWith(".") || dot) && await match(name)) continue selection;
            }
            selected.push(name);
          }
          names = selected;
        }
        const needsStat = parsed.flags.has("l") || parsed.flags.has("i") || sort === "time" || sort === "size";
        const children: ListingEntry[] = [];
        let parent: Awaited<ReturnType<typeof resolveFusePath>> | undefined;
        let failed = false;
        let batched: Map<string, FuseStat | undefined> | undefined;
        try {
          if (needsStat) {
            context.checkBudget?.();
            admitFilesystemModes(context, "ls", ["entry"]);
            const statNames = names.filter(name => { context.checkBudget?.(); return name !== "." && name !== ".."; });
            const stats = scanned ? statNames.map(name => { context.checkBudget?.(); return scanned.get(name)?.attr; }) : await statFuseChildren(context.fs, path, statNames, { signal: context.signal });
            batched = new Map(statNames.map((name, index) => { context.checkBudget?.(); return [name, stats[index]]; }));
          }
          for (const [index, name] of names.entries()) {
            if (index % 128 === 0) await yieldTurn(context.signal);
            context.checkBudget?.();
            const childPath = joinPath(path, name);
            const entryType = byName.get(name) ?? "directory";
            try {
              const known = batched?.get(name);
              if (known && !(dereference === "all" && known.type === "symlink")) {
                validatePath(childPath, context.fs.pathLimits);
                children.push({ path: childPath, display: name, stat: known });
              } else if (needsStat || (dereference === "all" && entryType === "symlink") || (indicator === "classify" && entryType === "file")) {
                // Symlinked directory paths still need full follow confirmation
                // and expanded path budgets on each inspection.
                if (path === physical && name !== "." && name !== "..") parent ??= await resolveFusePath(context.fs, path, { signal: context.signal });
                children.push(await inspect(childPath, name, false, name === "." || name === ".." ? undefined : parent?.ino));
              } else {
                children.push({
                  path: childPath,
                  display: name,
                  stat: name === "." ? stat : { type: entryType },
                });
              }
            } catch (error) {
              failed = true;
              await diagnostic(context, error);
              result.exitCode = Math.max(result.exitCode, 1);
              children.push({ path: childPath, display: name, stat: { type: entryType } });
            }
          }
        } catch (error) { failed = true; throw error; }
        finally { await parent?.forget().catch(error => { if (!failed) throw error; }); }
        await order(children, true);
        if (parsed.flags.has("l")) {
          let totalBytes = 0n;
          for (const child of children) {
            context.checkBudget?.();
            if (!("size" in child.stat)) continue;
            // Virtual filesystems may omit allocation; estimate only the display,
            // without presenting logical size as provider-reported allocation.
            totalBytes += child.stat.allocatedBytes ?? ((child.stat.size + 4095n) / 4096n) * 4096n;
          }
          await emit(`total ${parsed.flags.has("h") ? humanSize(totalBytes, path) : (totalBytes + 1023n) / 1024n}\n`);
          outputWritten = true;
        }
        await renderEntries(children);
        if (parsed.flags.has("R")) for (const child of children) {
          context.checkBudget?.();
          if (child.display === "." || child.display === "..") continue;
          if (child.stat.type === "directory") {
            const rendered = await eachOperand(context, [child.display], async () => {
              const observed = scanned?.get(child.display);
              await list({ ...child, display: childOperand(display, child.display) }, true, ancestors, observed?.fallback ? undefined : observed);
            });
            result.exitCode = Math.max(result.exitCode, rendered.exitCode);
          }
        }
      } finally { ancestors.delete(physical); }
    };
    // Entry records and both partitions coexist; paths can expand relative to cwd.
    let entryBytes = 0;
    for (const operand of operands) {
      context.checkBudget?.();
      entryBytes += 512 + 4 * (context.cwd.length + operand.length);
    }
    operandMemory.reserve(entryBytes);
    const entries: ListingEntry[] = [];
    let admitted = 0;
    const result = await eachOperand(context, operands, async operand => {
      if (admitted++ % 128 === 0) await yieldTurn(context.signal);
      context.checkBudget?.();
      entries.push(await inspect(pathOf(context, operand), operand, true));
    });
    if (result.exitCode !== 0) result.exitCode = 2;
    const files = entries.filter(entry => { context.checkBudget?.(); return parsed.flags.has("d") || entry.stat.type !== "directory"; });
    const directories = entries.filter(entry => { context.checkBudget?.(); return !parsed.flags.has("d") && entry.stat.type === "directory"; });
    await order(files);
    await order(directories);
    if (layout === "single-column" || layout === "long") {
      for (const entry of files) {
        const rendered = await eachOperand(context, [entry.display], async () => render(entry));
        result.exitCode = Math.max(result.exitCode, rendered.exitCode);
      }
    } else await renderEntries(files);
    for (const entry of directories) {
      const rendered = await eachOperand(context, [entry.display], async () => {
        await list(entry, operands.length > 1 || parsed.flags.has("R"));
      });
      result.exitCode = Math.max(result.exitCode, rendered.exitCode === 0 ? 0 : 2);
    }
    return result;
  });
  const command: CommandDefinition = { ...definition, filesystemRequirements: filesystemCommandRequirements.ls,
    async execute(context) {
      context.signal.throwIfAborted();
      const budget = context.memoryBudget, checkBudget = context.checkBudget;
      checkBudget?.();
      if (!budget && !checkBudget) return definition.execute(context);
      // Budget denial terminates the invocation, not just the current operand.
      const termination = new AbortController();
      let denied: { reason: unknown } | undefined;
      try {
        return await definition.execute({ ...context,
          signal: AbortSignal.any([context.signal, termination.signal]),
          ...(checkBudget ? { checkBudget() {
            try { checkBudget(); }
            catch (reason) { denied = { reason }; termination.abort(reason); throw reason; }
          } } : {}),
          ...(budget ? { memoryBudget: { reserve(bytes: number) {
            try { return budget.reserve(bytes); }
            catch (reason) { denied = { reason }; termination.abort(reason); throw reason; }
          } } } : {}),
        });
      } catch (error) {
        // AbortController supplies its own reason for undefined; retain the caller's.
        if (denied) throw denied.reason;
        throw error;
      }
    },
  };
  builtInDirectContextExecutors.add(command.execute);
  return command;
}

export function createLsCommands(options: LsCommandsOptions = {}): readonly CommandDefinition[] {
  return [createLsCommand(options)];
}

export function lsCommands(options: LsCommandsOptions = {}): VirtualShellPlugin {
  const commands = createLsCommands(options);
  return {
    name: "ls-commands",
    setup(host) {
      for (const command of commands) host.commands.register(command, { replace: options.replace ?? false });
    },
  };
}
