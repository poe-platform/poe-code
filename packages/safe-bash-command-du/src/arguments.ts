import { utf8ByteLength } from "safe-bash-byte-engine";
import { getCommandArguments, shellValueByteLength } from "safe-bash-contracts";
import { blockSize, thresholdSize, UsageError, type Format } from "./format.js";
import type { Budget } from "./budget.js";

export interface Arguments {
  readonly operands: readonly Uint8Array[];
  readonly all: boolean;
  readonly summarize: boolean;
  readonly total: boolean;
  readonly apparent: boolean;
  readonly countLinks: boolean;
  readonly nullOutput: boolean;
  readonly depth: number;
  readonly format: Format;
  readonly inodes: boolean;
  readonly exclusions: readonly Uint8Array[];
  readonly excludeFiles: readonly string[];
  readonly dereference: "none" | "args" | "all";
  readonly separate: boolean;
  readonly oneFileSystem: boolean;
  readonly threshold: bigint;
  readonly files0From: string | undefined;
  readonly time: "mtimeNs" | "atimeNs" | "ctimeNs" | undefined;
  readonly timeFormat: Uint8Array;
}

export function parse(budget: Budget): Arguments | { readonly information: string } {
  const { args, env } = budget.context;
  budget.check(args.length, budget.limits.maxArguments, "argument count");
  const values = getCommandArguments(budget.context);
  let bytes = 0;
  for (const [index, argument] of args.entries()) {
    budget.check(argument.length, budget.limits.maxArgumentBytes - bytes, "argument bytes");
    bytes += shellValueByteLength(values.values[index]!);
    budget.check(bytes, budget.limits.maxArgumentBytes, "argument bytes");
    budget.step(argument.length + 1);
    if (argument.includes("\0")) throw new UsageError("NUL in argument");
  }
  // Operand bytes, option slices and bounded parser scratch.
  const memory = budget.memory(2048 + args.length * 32 + bytes * 4);
  for (const selected of new Set([env.LC_ALL || env.LC_NUMERIC || env.LANG, env.LC_ALL || env.LC_CTYPE || env.LANG, env.LC_ALL || env.LC_COLLATE || env.LANG])) {
    if (selected === undefined) continue;
    budget.check(selected.length, budget.limits.maxArgumentBytes - bytes, "environment bytes");
    bytes += utf8ByteLength(selected);
    budget.check(bytes, budget.limits.maxArgumentBytes, "environment bytes");
    memory.reserve(selected.length * 8);
    budget.step(selected.length + 1);
  }
  const operands: Uint8Array[] = [];
  const exclusions: Uint8Array[] = [], excludeFiles: string[] = [];
  let inodes = false, separate = false, oneFileSystem = false;
  let threshold = 0n;
  let dereference: Arguments["dereference"] = "none";
  let all = false, summarize = false, total = false, apparent = false, countLinks = false, nullOutput = false;
  let depth: number | undefined;
  let format: Format | undefined;
  let options = true;
  let files0From: string | undefined;
  let time: Arguments["time"];
  let timeStyle: Uint8Array | undefined;
  const valueOptions = ["block-size", "max-depth", "exclude", "exclude-from", "threshold", "files0-from", "time-style"];
  const longOptions = [...valueOptions, "all", "summarize", "total", "human-readable", "si", "bytes", "apparent-size", "count-links", "null", "help", "version", "inodes", "dereference-args", "dereference", "no-dereference", "separate-dirs", "one-file-system", "time"];
  const valueOption = (flag: string, value: string): void => {
    if (flag === "files0-from") { files0From = value; return; }
    if (flag === "time") {
      const clocks = { atime: "atimeNs", access: "atimeNs", use: "atimeNs", ctime: "ctimeNs", status: "ctimeNs", mtime: "mtimeNs", modification: "mtimeNs" } as const;
      const matches = Object.keys(clocks).filter(name => name === value);
      const candidates = matches.length ? matches : Object.keys(clocks).filter(name => name.startsWith(value));
      const fields = new Set(candidates.map(name => clocks[name as keyof typeof clocks]));
      if (fields.size !== 1) throw new UsageError(`invalid argument '${value}' for '--time'`);
      time = fields.values().next().value;
      return;
    }
    if (flag === "X" || flag === "exclude-from") { excludeFiles.push(value); return; }
    if (flag === "t" || flag === "threshold") {
      threshold = thresholdSize(value);
      return;
    }
    if (flag === "B" || flag === "block-size") { format = blockSize(value); return; }
    if (!/^[+-]?\d+$/u.test(value) || !Number.isSafeInteger(Number(value))) throw new UsageError(`invalid maximum depth '${value}'`);
    depth = Number(value);
  };
  const flagOption = (flag: string): void => {
    switch (flag) {
      case "a": case "all": all = true; break;
      case "s": case "summarize": summarize = true; break;
      case "c": case "total": total = true; break;
      case "h": case "human-readable": format = blockSize("human-readable"); break;
      case "si": format = blockSize("si"); break;
      case "k": format = blockSize("1024"); break;
      case "m": format = blockSize("1048576"); break;
      case "b": case "bytes": apparent = true; format = blockSize("1"); break;
      case "apparent-size": apparent = true; break;
      case "l": case "count-links": countLinks = true; break;
      case "0": case "null": nullOutput = true; break;
      case "inodes": inodes = true; break;
      case "D": case "H": case "dereference-args": dereference = "args"; break;
      case "L": case "dereference": dereference = "all"; break;
      case "P": case "no-dereference": dereference = "none"; break;
      case "S": case "separate-dirs": separate = true; break;
      case "x": case "one-file-system": oneFileSystem = true; break;
      default: throw new UsageError(`unrecognized option '${flag.length === 1 ? "-" : "--"}${flag}'`);
    }
  };
  for (let index = 0; index < args.length; index++) {
    budget.active();
    const argument = args[index]!;
    if (options && argument === "--") { options = false; continue; }
    if (!options || argument === "-" || !argument.startsWith("-")) {
      operands.push(values.bytes(index)!);
      if (Object.hasOwn(env, "POSIXLY_CORRECT")) options = false;
      continue;
    }
    if (argument.startsWith("--")) {
      const equals = argument.indexOf("=");
      let flag = argument.slice(2, equals < 0 ? undefined : equals);
      if (!longOptions.includes(flag)) {
        const matches = longOptions.filter(name => name.startsWith(flag));
        if (matches.length !== 1) throw new UsageError(`${matches.length ? "ambiguous" : "unrecognized"} option '--${flag}'`);
        flag = matches[0]!;
      }
      if (flag === "time") {
        valueOption(flag, equals >= 0 ? argument.slice(equals + 1) : "mtime");
      } else if (valueOptions.includes(flag)) {
        const value = equals >= 0 ? argument.slice(equals + 1) : args[++index];
        if (value === undefined) throw new UsageError(`option '--${flag}' requires an argument`);
        if (flag === "time-style") timeStyle = values.bytes(index)!.subarray(equals >= 0 ? equals + 1 : 0);
        else if (flag === "exclude") exclusions.push(values.bytes(index)!.subarray(equals >= 0 ? equals + 1 : 0));
        else valueOption(flag, value);
      } else {
        if (equals >= 0) throw new UsageError(`option '--${flag}' does not accept an argument`);
        if (flag === "help") return { information: helpText };
        if (flag === "version") return { information: "du (safe-bash virtual implementation)\n" };
        flagOption(flag);
      }
    } else {
      for (let offset = 1; offset < argument.length; offset++) {
        budget.active();
        const flag = argument[offset]!;
        if (["B", "d", "X", "t"].includes(flag)) {
          const value = argument.slice(offset + 1) || args[++index];
          if (value === undefined) throw new UsageError(`option '-${flag}' requires an argument`);
          valueOption(flag, value);
          break;
        }
        flagOption(flag);
      }
    }
  }
  if (all && summarize) throw new UsageError("cannot combine --all and --summarize");
  if (summarize && depth !== undefined && depth !== 0) throw new UsageError("--summarize conflicts with --max-depth");
  if (!format) {
    let selected: string | undefined;
    for (const name of ["DU_BLOCK_SIZE", "BLOCK_SIZE", "BLOCKSIZE"]) {
      if (Object.hasOwn(env, name)) { selected = env[name]; break; }
    }
    if (selected !== undefined) {
      budget.check(selected.length, budget.limits.maxArgumentBytes - bytes, "environment bytes");
      budget.check(utf8ByteLength(selected), budget.limits.maxArgumentBytes - bytes, "environment bytes");
      memory.reserve(selected.length * 8);
      budget.step(selected.length + 1);
      try { format = blockSize(selected); }
      catch (error) {
        if (!(error instanceof UsageError)) throw error;
        format = blockSize(Object.hasOwn(env, "POSIXLY_CORRECT") ? "512" : "1024");
      }
    } else format = blockSize(Object.hasOwn(env, "POSIXLY_CORRECT") ? "512" : "1024");
  }
  if (files0From !== undefined && operands.length) throw new UsageError("file operands cannot be combined with --files0-from");
  let timeFormat: Uint8Array = new TextEncoder().encode("%Y-%m-%d %H:%M");
  if (time) {
    if (timeStyle === undefined) {
      const style = env.TIME_STYLE === "locale" ? "long-iso" : env.TIME_STYLE ?? "long-iso";
      budget.check(style.length, budget.limits.maxArgumentBytes, "time style bytes");
      budget.check(utf8ByteLength(style), budget.limits.maxArgumentBytes, "time style bytes");
      memory.reserve(style.length * 4);
      let start = 0;
      while (style.startsWith("posix-", start)) start += 6;
      budget.step(start);
      // GNU only selects the first line when the environment starts with '+'.
      const newline = style.startsWith("+") ? style.indexOf("\n") : -1;
      if (newline >= 0) budget.step(style.length - newline);
      timeStyle = new TextEncoder().encode(style.slice(start, newline < 0 ? undefined : newline));
    }
    budget.step(timeStyle.length + 1);
    if (timeStyle[0] === 43) timeFormat = timeStyle.subarray(1);
    else {
      const style = new TextDecoder("utf-8", { ignoreBOM: true }).decode(timeStyle);
      const styles = { "full-iso": "%Y-%m-%d %H:%M:%S.%N %z", "long-iso": "%Y-%m-%d %H:%M", iso: "%Y-%m-%d" };
      const matches = Object.keys(styles).filter(name => name.startsWith(style));
      if (matches.length !== 1) throw new UsageError(`invalid argument '${style}' for '--time-style'`);
      timeFormat = new TextEncoder().encode(styles[matches[0] as keyof typeof styles]);
    }
  }
  if (operands.length === 0 && files0From === undefined) operands.push(Uint8Array.of(46));
  for (const operand of operands) budget.text(operand);
  return { operands, all, summarize, total, apparent, countLinks, nullOutput, depth: summarize ? 0 : depth ?? Number.MAX_SAFE_INTEGER, format, inodes, exclusions, excludeFiles, dereference, separate, oneFileSystem, threshold, files0From, time, timeFormat };
}

export const helpText = `Usage: du [OPTION]... [--] [FILE]...
Report provider allocation; unknown allocation is an error, never logical size.
  -a, --all                 report files as well as directories
  -s, --summarize           report each operand only
  -c, --total               report a complete grand total
  -h, --human-readable      upward-rounded base-1024 units
      --si                 upward-rounded base-1000 units
  -k / -m                  report 1024 / 1048576 byte units
  -B, --block-size=SIZE     positive integer with optional K/M/G/T/P suffix
  -b, --bytes               apparent size in bytes
      --apparent-size      provider sizes, including directories
  -d, --max-depth=N         reporting depth only; traversal still bounded
  -l, --count-links         count every file and directory alias
  -0, --null                terminate records with NUL instead of newline
      --inodes             count entries instead of bytes
      --exclude=PATTERN    exclude matching paths
  -X, --exclude-from=FILE   read newline-separated exclusion patterns
  -D, -H, --dereference-args follow operand symlinks
  -L, --dereference         follow all symlinks
  -P, --no-dereference      count symlinks themselves (default)
  -S, --separate-dirs       omit subdirectory usage from directory rows
  -t, --threshold=SIZE      report sizes >= SIZE, or <= abs(negative SIZE)
  -x, --one-file-system     skip directories on other devices
      --files0-from=FILE   read NUL-separated operands (use - for stdin)
      --time[=WORD]        newest modification, access or status-change time
      --time-style=STYLE   full-iso, long-iso, iso or +strftime format
No mutation calls by this command; content reads only for input lists.
Incomplete totals are suppressed. Unknown identities count independently.
Traversal and output limits apply; adapters may have their own side effects.
`;
