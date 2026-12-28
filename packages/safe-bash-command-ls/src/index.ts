import { BytePath } from "@poe-code/safe-fs/core";
import { type FusePath, readFuseTree, type FuseTreeNode, resolveFusePath, statFuseChildren, statFusePath, toFsError, validatePath, type FuseInode } from "@poe-code/safe-fs/runtime-core";
import { FsError, getCommandArguments, joinPath, type CommandDefinition, type DirectoryEntry, type FuseStat, type VirtualShellPlugin } from "safe-bash-contracts";
import { shellValueBytes } from "safe-bash-contracts/value";
import { yieldTurn } from "safe-bash-contracts/yield";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { builtInDirectContextExecutors, concatenate, codeOf, define, diagnostic, options, output, pathOf, UsageError } from "safe-bash-io-engine/internal";
import { admitFilesystemModes, filesystemCommandRequirements } from "safe-bash-io-engine/commands/filesystem-requirements";
import { createByteDirectoryReader } from "safe-bash-io-engine/commands/directory-admission";
import { compilePattern } from "safe-bash-io-engine/shell/pattern";
import { portableWidth } from "safe-bash-command-fold";
import { TimeZone } from "safe-bash-calendar-engine/time-env/calendar";
import { DateFormatMemory, formatDate } from "safe-bash-calendar-engine/time-env/format";
import { settings, type TimeEnvLimits } from "safe-bash-calendar-engine/time-env/shared";
import { ListingMemory } from "./listing-memory.js";
import { compareNames, compareVersions, nameCollation } from "./sorting.js";
import { readAccountNames } from "./accounts.js";
import { formatSize, parseBlockSize, type SizeFormat } from "./size-format.js";
import { decodeName, joinName, nameWidth, quoteName, quotingStyles, type Name } from "./names.js";

export interface LsLimits extends Pick<TimeEnvLimits, "maxOutputBytes" | "maxFormatWidth"> {
  readonly maxDirectoryEntries: number;
  readonly maxRecursiveDirectoryDepth: number;
}

export interface LsCommandsOptions {
  readonly replace?: boolean;
  readonly limits?: Partial<LsLimits>;
}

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
  const readDirectory = createByteDirectoryReader(configuration.limits?.maxDirectoryEntries);
  const timeLimits = settings({ limits: {
    maxOutputBytes: configuration.limits?.maxOutputBytes ?? Infinity,
    maxFormatWidth: Math.min(configuration.limits?.maxFormatWidth ?? Infinity, configuration.limits?.maxOutputBytes ?? Infinity),
  } }).limits;
  const definition = define("ls", async context => {
    using operandMemory = new ListingMemory(context.memoryBudget);
    // Normalized short flags, parsed operands/options, and their array/map slots.
    let argumentBytes = 0;
    for (const argument of [...context.args, context.env.TIME_STYLE ?? "", context.env.QUOTING_STYLE ?? "", context.env.COLUMNS ?? ""]) {
      context.checkBudget?.();
      argumentBytes += 128 + argument.length * 128;
    }
    operandMemory.reserve(argumentBytes);
    const encoder = new TextEncoder();
    let outputBytes = 0;
    const emit = async (parts: readonly Name[]): Promise<void> => {
      context.signal.throwIfAborted();
      context.checkBudget?.();
      using memory = new ListingMemory(context.memoryBudget);
      // UTF-8 needs at most three bytes per UTF-16 code unit.
      memory.reserve(parts.reduce((size, part) => size + part.length * 6 + 64, 0));
      const bytes = concatenate(parts.map(part => typeof part === "string" ? encoder.encode(part) : part));
      if (outputBytes + bytes.length > timeLimits.maxOutputBytes) {
        throw new FsError("EFBIG", { message: `ls output limit exceeded (${timeLimits.maxOutputBytes})` });
      }
      await output(context, bytes);
      outputBytes += bytes.length;
    };
    const now = Date.now();
    let hidden: "none" | "all" | "almost-all" = "none";
    let dereference: "default" | "all" | "operands" | "operand-directories" = "default";
    let sort: "name" | "time" | "size" | "none" | "extension" | "version" | "width" | undefined;
    let timeKey: "mtimeNs" | "atimeNs" | "ctimeNs" | "birthtimeNs" = "mtimeNs";
    let explicitTime = false;
    let timeStyle = context.env.TIME_STYLE ?? "locale";
    let timeStyleBytes: Uint8Array | undefined;
    const timeLocale = context.env.LC_ALL || context.env.LC_TIME || context.env.LANG || "C";
    let indicator: "none" | "slash" | "file-type" | "classify" = "none";
    let quotingStyle: typeof quotingStyles[number] = "literal";
    if (context.env.QUOTING_STYLE !== undefined) {
      const selection = context.env.QUOTING_STYLE;
      const matches = quotingStyles.filter(style => style === selection);
      const candidates = matches.length ? matches : quotingStyles.filter(style => selection && style.startsWith(selection));
      if (candidates.length === 1) quotingStyle = candidates[0]!;
      else await diagnostic(context, new PublicDiagnostic(`ignoring invalid value of environment variable QUOTING_STYLE: '${selection}'`));
    }
    let groupDirectoriesFirst = false;
    let layout = "single-column" as "single-column" | "long" | "commas" | "vertical" | "horizontal";
    let showOwner = true;
    let showGroup = true;
    let fileSize: SizeFormat = { block: 1n, base: 0n, suffix: "" };
    let blockSize: SizeFormat = { block: 1024n, base: 0n, suffix: "" };
    let width = 80;
    const columns = context.env.COLUMNS;
    if (columns && Array.from(columns).every(char => { context.checkBudget?.(); return char >= "0" && char <= "9"; })
      && Number.isSafeInteger(Number(columns)) && Number(columns) > 0) width = Number(columns);
    let tabSize = 8;
    let hideControls = false;
    let hyperlink = false;
    const selectWidth = (selection: string | undefined): void => {
      if (selection === undefined) throw new UsageError("option requires an argument -- 'w'");
      if (!selection || !Array.from(selection).every(char => { context.checkBudget?.(); return char >= "0" && char <= "9"; }) || !Number.isSafeInteger(Number(selection))) {
        throw new UsageError(`invalid line width: '${selection}'`);
      }
      width = Number(selection);
    };
    const arguments_ = getCommandArguments(context);
    const operands: Name[] = [];
    const patterns: { key: string; bytes: Uint8Array }[] = [];
    const parsed = options(context.args, "aAl1dFprRLHhtSQcuiUfXvBbNngoGmxCskZqDw:I:T:", {
      size: "s", context: "Z", si: false, "block-size": "block-size:",
      "show-control-chars": false, "hide-control-chars": "q", zero: false, tabsize: "T", dired: "D", hyperlink: "hyperlink::", author: false, inode: "i", "quote-name": "Q", escape: "b", literal: "N", "quoting-style": "quoting-style:",
      all: "a", "almost-all": "A", directory: "d", classify: "classify::", "file-type": false,
      "indicator-style": "indicator-style:", reverse: "r", recursive: "R", dereference: "L",
      "dereference-command-line": "H", "dereference-command-line-symlink-to-dir": false,
      ignore: "I", hide: "hide:", "human-readable": "h", "ignore-backups": "B",
      "numeric-uid-gid": "n", "no-group": "G", width: "w", format: "format:", time: "time:",
      "time-style": "time-style:", "full-time": false, "group-directories-first": false,
      sort: "sort:", color: "color::", colour: "color::",
    }, false, index => {
      context.checkBudget?.();
      const value = arguments_.values[index]!;
      operands.push(typeof value === "string" ? value : shellValueBytes(value));
    }, (key, index, offset) => {
      if (key === "time-style") timeStyleBytes = arguments_.bytes(index)!.subarray(offset);
      if (key === "I" || key === "hide") {
        // Option prefixes are ASCII, so the parser's offset is also a byte offset.
        patterns.push({ key, bytes: arguments_.bytes(index)!.subarray(offset) });
      }
    }, (key, selection) => {
      context.checkBudget?.();
      if (key === "h" || key === "si") fileSize = blockSize = { block: 1n, base: key === "si" ? 1000n : 1024n, suffix: "" };
      else if (key === "block-size") fileSize = blockSize = parseBlockSize(selection!, () => context.checkBudget?.());
      else if (key === "k") blockSize = { block: 1024n, base: 0n, suffix: "" };
      if (key === "q") hideControls = true;
      else if (key === "show-control-chars") hideControls = false;
      else if (key === "zero") { hideControls = false; quotingStyle = "literal"; }
      if (key === "T") {
        if (!selection || !Array.from(selection).every(char => char >= "0" && char <= "9") || !Number.isSafeInteger(Number(selection))) throw new UsageError(`invalid tab size: '${selection ?? ""}'`);
        tabSize = Number(selection);
      }
      if (key === "hyperlink") {
        const mode = selection ?? "always";
        if (!["always", "auto", "never"].includes(mode)) throw new UsageError(`invalid argument '${selection}' for '--hyperlink'`);
        hyperlink = mode === "always" || mode === "auto" && (context.shellPredicates?.terminal(1) ?? false);
      }
      if (key === "w") selectWidth(selection);
      else if (key === "time-style") timeStyle = selection!;
      else if (key === "full-time") { timeStyle = "full-iso"; timeStyleBytes = undefined; layout = "long"; }
      else if (key === "group-directories-first") groupDirectoriesFirst = true;
      else if (key === "format") {
        const formats = { across: "horizontal", commas: "commas", horizontal: "horizontal", long: "long", "single-column": "single-column", verbose: "long", vertical: "vertical" } as const;
        const matches = Object.keys(formats).filter(name => name.startsWith(selection!));
        const name = Object.hasOwn(formats, selection!) ? selection : matches.length === 1 ? matches[0] : undefined;
        if (name === undefined) throw new UsageError(`invalid argument '${selection}' for '--format'`);
        layout = formats[name as keyof typeof formats];
      } else if (key === "color") {
        if (selection !== undefined && selection !== "never" && selection !== "auto" && selection !== "always") {
          throw new UsageError(`invalid argument '${selection}' for '--color'`);
        }
        // Listings use plain text even when callers request terminal colors.
      } else if (key === "time") {
        const aliases = { mtime: "mtimeNs", modification: "mtimeNs", atime: "atimeNs", access: "atimeNs", use: "atimeNs", ctime: "ctimeNs", status: "ctimeNs", birth: "birthtimeNs", creation: "birthtimeNs" } as const;
        const matches = Object.keys(aliases).filter(alias => alias.startsWith(selection!));
        const alias = Object.hasOwn(aliases, selection!) ? selection : matches.length === 1 ? matches[0] : undefined;
        if (alias === undefined) throw new UsageError(`invalid argument '${selection}' for '--time'`);
        timeKey = aliases[alias as keyof typeof aliases];
        explicitTime = true;
      } else if (key === "sort") {
        const sorts = ["name", "time", "size", "none", "extension", "version", "width"] as const;
        const matches = sorts.filter(name => name.startsWith(selection!));
        if (matches.length !== 1) throw new PublicDiagnostic(`${matches.length ? "ambiguous" : "invalid"} argument '${selection}' for '--sort'\nValid arguments are:\n${sorts.map(name => `  - '${name}'`).join("\n")}`);
        sort = matches[0]!;
      }
      if (key === "l" || key === "n") layout = "long";
      else if (key === "g") { layout = "long"; showOwner = false; }
      else if (key === "o") { layout = "long"; showGroup = false; }
      else if (key === "G") showGroup = false;
      else if (key === "1") { if (layout !== "long") layout = "single-column"; }
      else if (key === "m") layout = "commas";
      else if (key === "x") layout = "horizontal";
      else if (key === "C") layout = "vertical";
      if (key === "t") sort = "time";
      else if (key === "c") timeKey = "ctimeNs";
      else if (key === "u") timeKey = "atimeNs";
      else if (key === "S") sort = "size";
      else if (key === "U" || key === "f") sort = "none";
      else if (key === "X") sort = "extension";
      else if (key === "v") sort = "version";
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
    const ignored: { match: Awaited<ReturnType<typeof compilePattern>> | undefined; byteMatch: Awaited<ReturnType<typeof compilePattern>>; dot: boolean }[] = [];
    const patternWork = { signal: context.signal, remaining: Infinity, exhausted(): never { throw new UsageError("pattern work limit exceeded"); } };
    for (const { key, bytes } of patterns) {
      context.checkBudget?.();
      if (key === "hide" && hidden !== "none") continue;
      const pattern = decodeName(bytes);
      ignored.push({
        match: typeof pattern === "string" ? await compilePattern(pattern, patternWork) : undefined,
        byteMatch: await compilePattern(new TextDecoder("latin1").decode(bytes), patternWork),
        dot: bytes[0] === 46 || bytes[0] === 92 && bytes[1] === 46,
      });
    }
    const eol = parsed.flags.has("zero") ? "\0" : "\n";
    if (parsed.flags.has("zero") && layout !== "long") layout = "single-column";
    const dired = parsed.flags.has("D") && layout === "long" && !hyperlink;
    if (dired && parsed.flags.has("zero")) throw new UsageError("--dired and --zero are incompatible");
    const indent = dired ? "  " : "";
    using diredMemory = new ListingMemory(context.memoryBudget);
    const diredNames: number[] = [], diredDirectories: number[] = [];
    const recordRange = (ranges: number[], offset: number, prefix: string, name: Uint8Array) => {
      const start = offset + encoder.encode(prefix).length;
      ranges.push(start, start + name.length);
    };
    if (layout === "long") parsed.flags.add("l");
    else parsed.flags.delete("l");
    let timeFormats: (string | Uint8Array)[] = ["%b %e %_5Y", "%b %e %H:%M"];
    if (parsed.flags.has("l")) {
      while (timeStyle.startsWith("posix-")) {
        context.checkBudget?.();
        timeStyle = timeLocale === "C" || timeLocale === "POSIX" ? "locale" : timeStyle.slice(6);
        timeStyleBytes = timeStyleBytes?.subarray(6);
      }
      if (timeStyle.startsWith("+")) {
        if (timeStyleBytes) {
          const format = timeStyleBytes.subarray(1);
          const newline = format.indexOf(10);
          if (newline >= 0 && format.indexOf(10, newline + 1) >= 0) throw new UsageError("invalid time style format: expected at most one newline");
          timeFormats = newline < 0 ? [format] : [format.subarray(0, newline), format.subarray(newline + 1)];
        } else {
          timeFormats = timeStyle.slice(1).split("\n");
          if (timeFormats.length > 2) throw new UsageError("invalid time style format: expected at most one newline");
        }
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
    sort ??= (explicitTime || timeKey !== "mtimeNs") && !parsed.flags.has("l") ? "time" : "name";
    const compare = sort === "none" || sort === "version" ? undefined : nameCollation(context.env);
    const locale = (context.env.LC_ALL || context.env.LC_CTYPE || context.env.LANG || "C").toLowerCase();
    const utf8 = locale.includes("utf-8") || locale.includes("utf8");
    const formatName = (name: Name, memory: ListingMemory): Uint8Array => {
      memory.reserve(128 + name.length * (quotingStyle === "literal" && !hideControls ? 3 : 384));
      context.checkBudget?.();
      return quoteName(name, quotingStyle, utf8, hideControls, context.checkBudget);
    };
    const linkedName = (name: Uint8Array, path: FusePath, memory: ListingMemory): Uint8Array => {
      if (!hyperlink) return name;
      memory.reserve(256 + name.length * 2 + (typeof path === "string" ? path.length * 3 : path.bytes().length) * 32);
      const raw = typeof path === "string" ? encoder.encode(path) : path.bytes();
      // Drop redundant dot components without resolving through symlinks.
      const components: Uint8Array[] = [];
      let start = 0;
      for (let end = 0; end <= raw.length; end++) if (end === raw.length || raw[end] === 47) {
        if (end > start && !(end === start + 1 && raw[start] === 46)) components.push(raw.subarray(start, end));
        start = end + 1;
      }
      const bytes = components.length ? concatenate(components.flatMap(component => [Uint8Array.of(47), component])) : Uint8Array.of(47);
      let uri = "file://";
      for (const byte of bytes) {
        context.checkBudget?.();
        uri += byte >= 65 && byte <= 90 || byte >= 97 && byte <= 122 || byte >= 48 && byte <= 57 || "/-._~".includes(String.fromCharCode(byte))
          ? String.fromCharCode(byte) : `%${byte.toString(16).padStart(2, "0")}`;
      }
      return concatenate([encoder.encode(`\x1b]8;;${uri}\x07`), name, encoder.encode("\x1b]8;;\x07")]);
    };
    if (!operands.length) operands.push(".");
    const reportError = async (error: unknown, name: Name): Promise<void> => {
      context.signal.throwIfAborted();
      if (error instanceof FsError && error.code === "EPIPE") throw error;
      using memory = new ListingMemory(context.memoryBudget);
      if (typeof name !== "string") memory.reserve(128 + name.length * 384);
      const operand = typeof name === "string" ? name : new TextDecoder().decode(quoteName(name, "escape", utf8, false, context.checkBudget));
      await diagnostic(context, error, operand);
    };
    interface ListingEntry { path: FusePath; display: Name; stat: FuseStat | Pick<DirectoryEntry, "type">; width?: number; linkedDirectory?: boolean }
    let outputWritten = false;
    const inspect = async (path: FusePath, display: Name, operand = false, parent?: FuseInode): Promise<ListingEntry> => {
      context.checkBudget?.();
      admitFilesystemModes(context, "ls", ["entry"]);
      if (parent !== undefined && typeof path === "string") validatePath(path, context.fs.pathLimits);
      // Parent-relative inspection never follows links: absolute targets and ..
      // must retain the original filesystem view, including mount boundaries.
      let stat = await statFusePath(context.fs, parent === undefined ? path : typeof display === "string" ? display : new BytePath(display), {
        signal: context.signal, followFinal: parent === undefined && (dereference === "all" || operand && dereference === "operands"),
        ...(parent === undefined ? {} : { root: parent }),
      }).catch(error => {
        if (parent !== undefined && typeof path === "string" && error instanceof FsError && error.path === display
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
    const order = async (entries: ListingEntry[]): Promise<void> => {
      await yieldTurn(context.signal);
      context.checkBudget?.();
      if (sort === "none") return;
      if (groupDirectoriesFirst) for (const [index, entry] of entries.entries()) {
        if (index % 128 === 0) await yieldTurn(context.signal);
        context.checkBudget?.();
        if (entry.stat.type !== "symlink") continue;
        admitFilesystemModes(context, "ls", ["entry"]);
        // Resolve in the original filesystem view, but retain the link's own
        // metadata for indicators, long output, secondary sorting and recursion.
        try {
          entry.linkedDirectory = (await statFusePath(context.fs, entry.path, { signal: context.signal })).type === "directory";
        } catch (error) {
          context.signal.throwIfAborted();
          if (codeOf(error) !== "ENOENT" && codeOf(error) !== "ENOTDIR" && codeOf(error) !== "ELOOP") throw error;
        }
        context.signal.throwIfAborted();
      }
      if (sort === "width") {
        let characters = 0;
        for (const entry of entries) {
          context.checkBudget?.();
          context.signal.throwIfAborted();
          using memory = new ListingMemory(context.memoryBudget);
          const bytes = formatName(entry.display, memory);
          entry.width = nameWidth(bytes, utf8, 0, 0, () => { characters++; context.checkBudget?.(); });
          if (characters >= 128) { await yieldTurn(context.signal); characters = 0; }
        }
      }
      entries.sort((left, right) => {
        context.signal.throwIfAborted();
        context.checkBudget?.();
        if (sort === "width") {
          const difference = left.width! - right.width!;
          if (difference !== 0) return difference;
        } else if (sort === "time" || sort === "size") {
          const key = sort === "time" ? timeKey : "size";
          // GNU compares absent birth times as timespec {-1, -1}.
          const leftValue = "size" in left.stat ? left.stat[key] ?? (key === "birthtimeNs" ? -1000000001n : undefined) : 0n;
          const rightValue = "size" in right.stat ? right.stat[key] ?? (key === "birthtimeNs" ? -1000000001n : undefined) : 0n;
          if (leftValue === undefined || rightValue === undefined) throw new FsError("ENOTSUP", { message: "file sorting metadata unavailable" });
          if (leftValue > rightValue) return -1;
          if (leftValue < rightValue) return 1;
        } else if (sort === "extension") {
          if (compare === compareNames && (typeof left.display !== "string" || typeof right.display !== "string")) {
            // C collation must compare original suffix bytes, including the dot.
            const a = typeof left.display === "string" ? encoder.encode(left.display) : left.display;
            const b = typeof right.display === "string" ? encoder.encode(right.display) : right.display;
            let ai = a.lastIndexOf(46), bi = b.lastIndexOf(46);
            if (ai < 0) ai = a.length;
            if (bi < 0) bi = b.length;
            for (; ai < a.length && bi < b.length; ai++, bi++) if (a[ai] !== b[bi]) return a[ai]! - b[bi]!;
            const difference = (a.length - ai) - (b.length - bi);
            if (difference) return difference;
          } else {
            const extOf = (s: string) => { const dot = s.lastIndexOf("."); return dot >= 0 ? s.slice(dot) : ""; };
            const le = extOf(typeof left.display === "string" ? left.display : new TextDecoder("latin1").decode(left.display)), re = extOf(typeof right.display === "string" ? right.display : new TextDecoder("latin1").decode(right.display));
            const difference = compare!(le, re);
            if (difference) return difference;
          }
        } else if (sort === "version") {
          return compareVersions(typeof left.display === "string" ? encoder.encode(left.display) : left.display, typeof right.display === "string" ? encoder.encode(right.display) : right.display);
        }
        if (typeof left.display === "string" && typeof right.display === "string") return compare!(left.display, right.display);
        const a = typeof left.display === "string" ? encoder.encode(left.display) : left.display;
        const b = typeof right.display === "string" ? encoder.encode(right.display) : right.display;
        for (let index = 0; index < Math.min(a.length, b.length); index++) if (a[index] !== b[index]) return a[index]! - b[index]!;
        return a.length - b.length;
      });
      if (parsed.flags.has("r")) entries.reverse();
      if (groupDirectoriesFirst) entries.sort((left, right) => {
        context.signal.throwIfAborted();
        context.checkBudget?.();
        const leftDirectory = left.stat.type === "directory" || left.linkedDirectory;
        const rightDirectory = right.stat.type === "directory" || right.linkedDirectory;
        return leftDirectory ? (rightDirectory ? 0 : -1) : rightDirectory ? 1 : 0;
      });
      await yieldTurn(context.signal);
    };
    using accountMemory = new ListingMemory(context.memoryBudget);
    const owners = layout === "long" && !parsed.flags.has("n") && (showOwner || parsed.flags.has("author"))
      ? await readAccountNames(context, "/etc/passwd", accountMemory) : new Map<number, string>();
    const groups = layout === "long" && !parsed.flags.has("n") && showGroup
      ? await readAccountNames(context, "/etc/group", accountMemory) : new Map<number, string>();
    const fieldsFor = (stat: ListingEntry["stat"]) => {
      const known = "size" in stat ? stat : undefined;
      return {
        inode: String(known?.ino ?? "?"), blocks: parsed.flags.has("s") ? formatSize(known?.allocatedBytes, blockSize) : "",
        links: String(known ? known.nlink ?? 1 : "?"),
        owner: known ? owners.get(known.uid ?? 0) ?? String(known.uid ?? 0) : "?",
        group: known ? groups.get(known.gid ?? 0) ?? String(known.gid ?? 0) : "?",
        size: known?.type === "character" ? "" : formatSize(known?.size, fileSize),
        major: known?.type === "character" ? String(known.rdevMajor ?? "?") : "",
        minor: known?.type === "character" ? String(known.rdevMinor ?? "?") : "",
      };
    };
    const fieldWidth = (text: string): number => {
      let width = 0;
      for (const char of text) { context.checkBudget?.(); width += Math.max(0, portableWidth(char.codePointAt(0)!)); }
      return width;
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
    const render = async ({ path, display, stat }: ListingEntry, widths: ReturnType<typeof measure>, alignQuotes: boolean): Promise<void> => {
      context.checkBudget?.();
      using rendering = new ListingMemory(context.memoryBudget);
      // Name/metadata fields and the assembled UTF-16 output line coexist.
      rendering.reserve(512 + display.length * 32);
      const name = formatName(display, rendering);
      const namePadding = alignQuotes && name[0] !== 39 && name[0] !== 34 ? " " : "";
      let suffix = suffixFor(stat);
      rendering.reserve(256 + Object.values(widths).reduce((sum, size) => sum + size, 0) * 8);
      if (!parsed.flags.has("l")) {
        const known = "size" in stat ? stat : undefined;
        const prefix = `${indent}${parsed.flags.has("i") ? String(known?.ino ?? "?").padStart(widths.inode) + " " : ""}${parsed.flags.has("s") ? formatSize(known?.allocatedBytes, blockSize).padStart(widths.blocks) + " " : ""}`;
        await emit([prefix, parsed.flags.has("Z") ? "? " : "", linkedName(name, path, rendering), suffix, eol]);
        outputWritten = true;
        return;
      }
      const fields = fieldsFor(stat);
      const prefix = `${indent}${parsed.flags.has("i") ? fields.inode.padStart(widths.inode) + " " : ""}${parsed.flags.has("s") ? fields.blocks.padStart(widths.blocks) + " " : ""}`;
      const owner = fields.owner + " ".repeat(Math.max(0, widths.owner - fieldWidth(fields.owner)));
      const group = fields.group + " ".repeat(Math.max(0, widths.group - fieldWidth(fields.group)));
      const ownerField = "size" in stat && owners.has(stat.uid ?? 0) ? owner : fields.owner.padStart(widths.owner);
      const groupField = "size" in stat && groups.has(stat.gid ?? 0) ? group : fields.group.padStart(widths.group);
      const metadata = `${modeText(stat)} ${fields.links.padStart(widths.links)}${showOwner ? ` ${ownerField}` : ""}${showGroup ? ` ${groupField}` : ""}${parsed.flags.has("author") ? ` ${ownerField}` : ""}${parsed.flags.has("Z") ? " ?" : ""}`;
      if (!("size" in stat)) {
        const before = `${prefix}${metadata} ${"?".padStart(widths.size)} ? ${namePadding}`;
        const offset = outputBytes;
        if (dired) diredMemory.reserve(64);
        await emit([before, linkedName(name, path, rendering), suffix, eol]);
        if (dired) recordRange(diredNames, offset, before, name);
      } else {
        let size = fields.size;
        // GNU ls uses half an average Gregorian year to classify recent times.
        const instant = stat[timeKey];
        if (instant === undefined && timeKey !== "birthtimeNs") throw new FsError("ENOTSUP", { ...(typeof path === "string" ? { path } : {}), message: "timestamp unavailable" });
        const recent = instant !== undefined && instant > BigInt(now - 15_778_476_000) * 1_000_000n && instant <= BigInt(now) * 1_000_000n;
        using memory = new DateFormatMemory(context.memoryBudget);
        const date = instant === undefined ? "?" : formatDate(timeFormats[recent && timeFormats.length === 2 ? 1 : 0]!,
          instant, timeZone!, timeLimits, timeLocale, undefined, context.checkBudget, memory).slice(0, -1);
        rendering.reserve(date.length * 2);
        let target: Name = "";
        if (stat.type === "symlink") {
          admitFilesystemModes(context, "ls", ["link"]);
          const retained = await resolveFusePath(context.fs, path, { signal: context.signal, followFinal: false });
          let link: Name;
          try { link = decodeName(await context.fs.readlink(retained.ino, { signal: context.signal })); }
          finally { await retained.forget(); }
          const targetStat = indicator === "none" || indicator === "slash" ? undefined : await statFusePath(context.fs, path, { signal: context.signal }).catch(error => {
            context.signal.throwIfAborted();
            if (codeOf(error) === "ENOENT" || codeOf(error) === "ENOTDIR" || codeOf(error) === "ELOOP") return undefined;
            throw error;
          });
          suffix = "";
          rendering.reserve(64 + link.length * 32);
          target = concatenate([encoder.encode(" -> "), formatName(link, rendering), encoder.encode(targetStat ? suffixFor(targetStat) : "")]);
        }
        if (stat.type === "character") {
          for (const number of [stat.rdevMajor, stat.rdevMinor]) {
            if (number !== undefined && number < 0n) {
              throw new FsError("EIO", { ...(typeof path === "string" ? { path } : {}), message: "invalid device number" });
            }
          }
          size = `${fields.major.padStart(widths.major)}, ${fields.minor.padStart(widths.minor)}`;
        }
        const before = `${prefix}${metadata} ${size.padStart(widths.size)} `;
        const offset = outputBytes;
        if (dired) diredMemory.reserve(64);
        await emit([before, date, " ", namePadding, linkedName(name, path, rendering), suffix, target, eol]);
        if (dired) recordRange(diredNames, offset + (typeof date === "string" ? encoder.encode(date).length : date.length) + 1 + namePadding.length, before, name);
      }
      outputWritten = true;
    };
    const measure = (entries: ListingEntry[]) => {
      const widths = { inode: 0, blocks: 0, links: 0, owner: 0, group: 0, size: 0, major: 0, minor: 0 };
      if (layout !== "long" && !parsed.flags.has("s") && !parsed.flags.has("i")) return widths;
      for (const entry of entries) {
        context.checkBudget?.();
        using memory = new ListingMemory(context.memoryBudget);
        memory.reserve(1024);
        const fields = fieldsFor(entry.stat);
        for (const key of ["inode", "blocks", "links", "owner", "group", "size", "major", "minor"] as const) {
          widths[key] = Math.max(widths[key], fieldWidth(fields[key]));
        }
      }
      if (widths.major) widths.size = Math.max(widths.size, widths.major + widths.minor + 2);
      return widths;
    };
    const renderEntries = async (entries: ListingEntry[], operands = false): Promise<void> => {
      context.checkBudget?.();
      const widths = measure(entries);
      // An opening shell quote occupies the alignment cell for quoted names.
      // Decide per listing; headings and symlink targets do not participate.
      const alignQuotes = (quotingStyle === "shell" || quotingStyle === "shell-escape")
        && layout !== "single-column" && layout !== "commas" && entries.some(({ display }) => {
          using memory = new ListingMemory(context.memoryBudget);
          const name = formatName(display, memory);
          return name[0] === 39 || name[0] === 34;
        });
      if (layout === "long" || layout === "single-column") {
        for (const entry of entries) {
          if (operands) {
            try { await render(entry, widths, alignQuotes); }
            catch (error) {
              await reportError(error, entry.display);
              result.exitCode = Math.max(result.exitCode, 1);
            }
          } else await render(entry, widths, alignQuotes);
        }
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
      const names: Uint8Array[] = [], printed: Uint8Array[] = [];
      for (const { display, stat, path } of entries) {
        const name = formatName(display, rendering), suffix = encoder.encode(suffixFor(stat));
        const namePadding = alignQuotes && name[0] !== 39 && name[0] !== 34 ? " " : "";
        const prefix = encoder.encode(`${parsed.flags.has("i") ? `${"ino" in stat ? stat.ino ?? "?" : "?"} ` : ""}${parsed.flags.has("s") ? formatSize("allocatedBytes" in stat ? stat.allocatedBytes : undefined, blockSize) + " " : ""}${parsed.flags.has("Z") ? "? " : ""}${namePadding}`);
        const plain = concatenate([prefix, name, suffix]);
        names.push(plain);
        printed.push(hyperlink ? concatenate([prefix, linkedName(name, path, rendering), suffix]) : plain);
      }
      const nameWidths: (number | undefined)[] = [];
      const cellWidth = (index: number, start = 0) => nameWidths[index] ?? nameWidth(names[index]!, utf8, tabSize, start, context.checkBudget);
      if (layout === "commas") {
        let line: Name[] = [], cells = 0;
        for (let index = 0; index < names.length; index++) {
          if (index % 128 === 0) await yieldTurn(context.signal);
          context.checkBudget?.();
          const comma = index < names.length - 1 ? "," : "";
          // GNU reserves a comma cell even for the final name.
          if (line.length && width && cells + 1 + cellWidth(index, cells + 1) + 1 > width) {
            line.push(eol); await emit(line); line = []; cells = 0;
          }
          if (line.length) { line.push(" "); cells++; }
          cells += cellWidth(index, cells) + comma.length;
          line.push(printed[index]!, comma);
        }
        if (line.length) { line.push(eol); await emit(line); }
      } else if (names.length) {
        let work = 0, minimumWidth = Infinity;
        for (const name of names) {
          context.checkBudget?.();
          // Literal tabs depend on the starting column; all other displayed
          // names can be measured once, including quoted tabs and Unicode.
          const cells = tabSize && name.includes(9) ? undefined : nameWidth(name, utf8, tabSize, 0, () => {
            work++; context.checkBudget?.();
          });
          nameWidths.push(cells);
          minimumWidth = Math.min(minimumWidth, cells ?? 0);
          if (++work >= 128) { await yieldTurn(context.signal); work = 0; }
        }
        let columns = width ? Math.min(names.length, Math.max(1, Math.floor((width - 1) / 3))) : names.length;
        // Every occupied column needs at least the shortest name plus its
        // separator. Vertical candidates with extra empty columns have the
        // same rows as an occupied candidate within this bound.
        if (width) columns = Math.min(columns, Math.max(1, Math.floor((width + 1) / (minimumWidth + 2))));
        const widths = Array<number>(columns);
        let rows = 0;
        for (; columns > 0; columns--) {
          if (++work >= 128) { await yieldTurn(context.signal); work = 0; }
          context.checkBudget?.();
          rows = Math.ceil(names.length / columns);
          widths.length = columns;
          // GNU counts each column as at least three cells, including its
          // separator except in the final column, and requires a strict fit.
          widths.fill(3);
          let start = 0;
          for (let column = 0; column < columns; column++) {
            for (let row = 0; row < rows; row++) {
              const index = layout === "vertical" ? column * rows + row : row * columns + column;
              if (index >= names.length) break;
              if (++work >= 128) { await yieldTurn(context.signal); work = 0; }
              context.checkBudget?.();
              widths[column] = Math.max(widths[column]!, cellWidth(index, start) + (column < columns - 1 ? 2 : 0));
            }
            start += widths[column]!;
            if (width && columns > 1 && start >= width) break;
          }
          if (!width || columns === 1 || start < width) break;
        }
        for (let row = 0; row < rows; row++) {
          const line: Name[] = [];
          let cells = 0;
          for (let column = 0; column < columns; column++) {
            context.checkBudget?.();
            const index = layout === "vertical" ? column * rows + row : row * columns + column;
            if (index >= names.length) break;
            const next = layout === "vertical" ? index + rows : index + 1;
            const target = cells + widths[column]!;
            line.push(printed[index]!);
            cells += cellWidth(index, cells);
            if (column < columns - 1 && next < names.length) {
              let padding = "";
              while (tabSize && target - cells > 1 && cells + tabSize - cells % tabSize <= target) {
                context.checkBudget?.(); padding += "\t"; cells += tabSize - cells % tabSize;
              }
              padding += " ".repeat(target - cells); cells = target;
              line.push(padding);
            }
          }
          line.push(eol); await emit(line);
        }
      }
      if (entries.length) outputWritten = true;
    };
    const list = async ({ path, display, stat }: ListingEntry, header: boolean, ancestors = new Set<string>(), tree?: FuseTreeNode): Promise<void> => {
      context.signal.throwIfAborted();
      context.checkBudget?.();
      admitFilesystemModes(context, "ls", ["directory"]);
      let physical: Name;
      if (tree) physical = typeof path === "string" ? path : path.bytes();
      else {
        const resolved = await resolveFusePath(context.fs, path, { signal: context.signal });
        try { physical = decodeName(resolved.canonicalPath.bytes()); }
        finally { await resolved.forget(); }
      }
      const identity = typeof physical === "string" ? physical : physical.join(",");
      if (ancestors.has(identity)) {
        result.exitCode = 2;
        throw new FsError("ELOOP", typeof path === "string" ? { path } : {});
      }
      context.signal.throwIfAborted();
      if (ancestors.size > maxRecursiveDirectoryDepth) {
        throw new FsError("ELOOP", { ...(typeof path === "string" ? { path } : {}), message: `ls directory depth limit exceeded (${maxRecursiveDirectoryDepth})` });
      }
      using memory = new ListingMemory(context.memoryBudget);
      memory.reserve(128 + 2 * (physical.length + display.length));
      ancestors.add(identity);
      try {
        if (header) {
          using rendering = new ListingMemory(context.memoryBudget);
          rendering.reserve(32 + display.length * 32);
          const before = `${outputWritten ? "\n" : ""}${indent}`;
          const name = formatName(display, rendering);
          const offset = outputBytes;
          if (dired) diredMemory.reserve(64);
          await emit([before, name, ":\n"]);
          if (dired) recordRange(diredDirectories, offset, before, name);
          outputWritten = true;
        }
        if (!context.memoryBudget && !tree && parsed.flags.has("R") && sort !== "none" && dereference !== "all" && typeof path === "string" && path === physical && context.fs.scanTree) {
          const root = await resolveFusePath(context.fs, path, { signal: context.signal });
          try { tree = await readFuseTree(context.fs, root.ino, path, Infinity, { signal: context.signal, stat: true,
            ...(configuration.limits?.maxDirectoryEntries === undefined ? {} : { maxDirectoryEntries: configuration.limits.maxDirectoryEntries }) }); }
          finally { await root.forget(); }
        }
        const scanned = tree ? new Map(tree.children.map(child => { context.checkBudget?.(); return [decodeName(child.name), child] as const; })) : undefined;
        using listing = scanned ? undefined : await readDirectory(context, path, sort !== "none");
        const entries = scanned ? [...scanned].map(([name, child]) => { context.checkBudget?.(); return { name, type: child.type }; }) : listing!;
        // Conservatively admit construction records, children, sort workspace,
        // and joined UTF-16 paths through recursion, including retired records.
        const pathLength = typeof path === "string" ? path.length : path.bytes().length;
        let listingBytes = hidden === "all" ? 2 * (768 + 2 * (pathLength + 3)) : 0;
        for (const entry of entries) {
          context.checkBudget?.();
          listingBytes += 768 + 2 * (pathLength + entry.name.length + 1);
        }
        memory.reserve(listingBytes);
        const decoded = entries.map(entry => ({ name: typeof entry.name === "string" ? entry.name : decodeName(entry.name), type: entry.type }));
        entries.length = 0;
        const byName = new Map(decoded.map(entry => { context.checkBudget?.(); return [entry.name, entry.type] as const; }));
        let names = decoded.map(entry => { context.checkBudget?.(); return entry.name; }).filter(name => (hidden !== "none" || !(name[0] === "." || name[0] === 46)) && (!parsed.flags.has("B") || !(name[name.length - 1] === "~" || name[name.length - 1] === 126)));
        decoded.length = 0;
        if (hidden === "all") for (const name of [".", ".."]) {
          const index = names.findIndex(entry => { context.checkBudget?.(); return typeof entry !== "string" || entry > name; });
          names.splice(index < 0 ? names.length : index, 0, name);
        }
        if (ignored.length) {
          const selected: Name[] = [];
          selection: for (const [index, name] of names.entries()) {
            if (index % 128 === 0) await yieldTurn(context.signal);
            for (const { match, byteMatch, dot } of ignored) {
              context.checkBudget?.();
              if ((!(name[0] === "." || name[0] === 46) || dot) && (typeof name === "string" && match ? await match(name) : await byteMatch(new TextDecoder("latin1").decode(typeof name === "string" ? encoder.encode(name) : name)))) continue selection;
            }
            selected.push(name);
          }
          names = selected;
        }
        const needsStat = parsed.flags.has("l") || parsed.flags.has("s") || parsed.flags.has("i") || sort === "time" || sort === "size";
        const children: ListingEntry[] = [];
        let parent: Awaited<ReturnType<typeof resolveFusePath>> | undefined;
        let failed = false;
        let batched: Map<Name, FuseStat | undefined> | undefined;
        try {
          if (needsStat) {
            context.checkBudget?.();
            admitFilesystemModes(context, "ls", ["entry"]);
            const statNames = names.filter(name => { context.checkBudget?.(); return name !== "." && name !== ".."; });
            const stats = scanned ? statNames.map(name => { context.checkBudget?.(); return scanned.get(name)?.attr; }) : typeof path === "string" && statNames.every(name => typeof name === "string") ? await statFuseChildren(context.fs, path, statNames, { signal: context.signal }) : statNames.map(() => undefined);
            batched = new Map(statNames.map((name, index) => { context.checkBudget?.(); return [name, stats[index]]; }));
          }
          for (const [index, name] of names.entries()) {
            if (index % 128 === 0) await yieldTurn(context.signal);
            context.checkBudget?.();
            const joined = typeof path === "string" && typeof name === "string" ? joinPath(path, name) : joinName(typeof path === "string" ? path : path.bytes(), name);
            const childPath = typeof joined === "string" ? joined : new BytePath(joined);
            const entryType = byName.get(name) ?? "directory";
            try {
              const known = batched?.get(name);
              if (known && !(dereference === "all" && known.type === "symlink")) {
                if (typeof childPath === "string") validatePath(childPath, context.fs.pathLimits);
                children.push({ path: childPath, display: name, stat: known });
              } else if (needsStat || (dereference === "all" && entryType === "symlink" && (parsed.flags.has("R") || indicator !== "none")) || (indicator === "classify" && entryType === "file")) {
                // Symlinked directory paths still need full follow confirmation
                // and expanded path budgets on each inspection.
                if (typeof path === "string" && typeof name === "string" && path === physical && name !== "." && name !== "..") parent ??= await resolveFusePath(context.fs, path, { signal: context.signal });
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
        // Children own the names and metadata still needed for output and recursion.
        // Retire construction records while preserving their conservative admission.
        byName.clear();
        names.length = 0;
        batched?.clear();
        await order(children);
        if (parsed.flags.has("l") || parsed.flags.has("s")) {
          let totalBytes: bigint | undefined = 0n;
          for (const child of children) {
            context.checkBudget?.();
            if (!("size" in child.stat)) continue;
            if (child.stat.allocatedBytes === undefined) { totalBytes = undefined; break; }
            totalBytes += child.stat.allocatedBytes;
          }
          await emit([`${indent}total ${formatSize(totalBytes, blockSize)}${eol}`]);
          outputWritten = true;
        }
        await renderEntries(children);
        if (parsed.flags.has("R")) for (const child of children) {
          context.checkBudget?.();
          if (child.display === "." || child.display === "..") continue;
          if (child.stat.type === "directory") {
            try {
              const observed = scanned?.get(child.display);
              await list({ ...child, display: joinName(display, child.display) }, true, ancestors, observed?.fallback ? undefined : observed);
            } catch (error) {
              await reportError(error, joinName(display, child.display));
              result.exitCode = Math.max(result.exitCode, 1);
            }
          }
        }
      } finally { ancestors.delete(identity); }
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
    const result = { exitCode: 0 };
    for (const operand of operands) {
      context.signal.throwIfAborted();
      try {
        if (admitted++ % 128 === 0) await yieldTurn(context.signal);
        context.checkBudget?.();
        const path = typeof operand === "string" ? pathOf(context, operand)
          : new BytePath(operand[0] === 47 ? operand : concatenate([encoder.encode(pathOf(context, ".").slice(0, -1)), operand]));
        entries.push(await inspect(path, operand, true));
      } catch (error) {
        await reportError(error, operand);
        result.exitCode = 2;
      }
    }
    const files = entries.filter(entry => { context.checkBudget?.(); return parsed.flags.has("d") || entry.stat.type !== "directory"; });
    const directories = entries.filter(entry => { context.checkBudget?.(); return !parsed.flags.has("d") && entry.stat.type === "directory"; });
    await order(files);
    await order(directories);
    await renderEntries(files, true);
    for (const entry of directories) {
      try {
        await list(entry, operands.length > 1 || parsed.flags.has("R"));
      } catch (error) {
        await reportError(error, entry.display);
        result.exitCode = 2;
      }
    }
    if (dired) {
      if (diredNames.length) await emit([`//DIRED// ${diredNames.join(" ")}\n`]);
      if (diredDirectories.length) await emit([`//SUBDIRED// ${diredDirectories.join(" ")}\n`]);
      await emit([`//DIRED-OPTIONS// --quoting-style=${quotingStyle}\n`]);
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
