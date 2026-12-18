import { readFuseFileStream } from "@poe-code/safe-fs/runtime-core";
import { Pattern } from "safe-bash-regex-engine";
import { Budget } from "safe-bash-regex-engine/text/budget";
import { FsError } from "safe-bash-contracts";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { yieldTurn } from "safe-bash-contracts/yield";
import { lessOptions, searchDecoder } from "./environment.js";

import { posixPath as pathPosix } from "safe-bash-contracts/path";

import {
  commandRuntimeIdentity,
  getCommandArguments,
  readBytes,
  toByteSource,
  writeBytes,
  writeText,
  type ByteSource,
  type CommandContext,
  type CommandDefinition,
  type CommandResult,
} from "safe-bash-contracts";

const textEncoder = new TextEncoder();

export interface LessLimits {
  readonly maxInputBytes: number;
}

export interface LessCommandsOptions {
  readonly replace?: boolean;
  readonly limits?: Partial<LessLimits>;
  readonly maxInputBytes?: number;
}

export type PagerLimits = LessLimits;
export type PagerCommandsOptions = LessCommandsOptions;
export type PagerOptions = LessCommandsOptions;

export function settings(options: LessCommandsOptions = {}): LessLimits {
  const limits: LessLimits = {
    maxInputBytes: options.limits?.maxInputBytes ?? options.maxInputBytes ?? Infinity,
  };
  for (const [name, value] of Object.entries(limits)) {
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) throw new RangeError(`Invalid less limit: ${name}`);
  }
  return Object.freeze(limits);
}

async function* readSourceBytes(
  source: ByteSource, context: CommandContext, admit: (bytes: number) => void, maxBytes: number,
): AsyncGenerator<Uint8Array> {
  let bytes = new Uint8Array(0);
  let release: (() => void) | undefined;
  let total = 0;
  let quantum = 0;
  let chunksRead = 0;
  try {
    for await (const chunk of readBytes(source, context.signal)) {
      admit(chunk.byteLength);
      context.signal.throwIfAborted();
      const needed = total + chunk.byteLength;
      if (needed > bytes.length) {
        const capacity = Math.min(maxBytes, Math.max(needed, bytes.length * 2));
        const releaseNext = context.memoryBudget?.reserve(capacity);
        let next: Uint8Array<ArrayBuffer>;
        try {
          next = new Uint8Array(capacity);
          next.set(bytes.subarray(0, total));
        } catch (error) {
          releaseNext?.();
          throw error;
        }
        bytes = next;
        release?.();
        release = releaseNext;
      }
      bytes.set(chunk, total);
      total = needed;
      quantum += Math.max(1, chunk.byteLength);
      if (quantum >= 16384 || ++chunksRead >= 128) { quantum = 0; chunksRead = 0; await yieldTurn(context.signal); }
    }
    // Keep the buffer admitted until formatting and the downstream writes finish.
    yield bytes.subarray(0, total);
  } finally { release?.(); }
}

export function createPagerCommand(name: "less" | "more", options: LessCommandsOptions = {}, readInput?: (file: string) => ByteSource): CommandDefinition {
  const limits = settings(options);
  return {
    name,
    description: `Non-interactive ${name} pager pass-through`,
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context: CommandContext): Promise<CommandResult> {
      let inputBytes = 0;
      const admit = (bytes: number): void => {
        context.signal.throwIfAborted();
        inputBytes += bytes;
        context.inputBudget?.check(inputBytes);
        if (inputBytes > maxBytes) throw new PublicDiagnostic(`input exceeds maximum size of ${maxBytes} bytes`);
      };
      const maxBytes = Math.min(limits.maxInputBytes, (context as { limits?: { maxInputBytes?: number } }).limits?.maxInputBytes ?? limits.maxInputBytes, context.inputBudget?.maxBytes ?? Infinity);
      context.signal.throwIfAborted();
      let lineNumbers = false;
      let squeezeBlank = false;
      let ignoreCase: false | "smart" | "always" = false;
      let startLine = 1;
      let everyFile = false;
      let startSearch: string | undefined;
      const files: string[] = [];
      const usage = name === "more"
        ? "Usage: more [-s|--squeeze] [-n|--lines NUMBER] [-h|--help] [+LINE|+/PATTERN] [FILE...]\n"
        : "Usage: less [-Ns] [+LINE|+G|+/PATTERN] [++COMMAND] [FILE...]\n";
      const commandArgs = getCommandArguments(context).args;
      const defaults = name === "less" ? lessOptions(context.env.LESS ?? "")
        : (context.env.MORE ?? "").split(/[ \t\n]+/u).filter(Boolean);
      for (const args of [defaults, commandArgs]) {
        let endOfOptions = false;
        for (let i = 0; i < args.length; i++) {
          let arg = args[i]!;
          if (!endOfOptions && arg === "--") {
            endOfOptions = true;
            continue;
          }
          if (!endOfOptions && arg.startsWith("--")) {
            const matches = matchingLongOptions(arg, name);
            if (matches.length !== 1) {
              await writeText(context.stderr, `${name}: ${matches.length ? "ambiguous" : "unsupported"} option: ${arg}\n`);
              return { exitCode: 1 };
            }
            arg = matches[0]!;
          }
          if (!endOfOptions && (arg === "--help" || arg === "-?")) {
            await writeText(context.stdout, usage);
            return { exitCode: 0 };
          }
          if (!endOfOptions && (arg === "--version" || arg === "-V")) {
            await writeText(context.stdout, `${name} (virtual-bash)\n`);
            return { exitCode: 0 };
          }
          if (!endOfOptions && arg.startsWith("+")) {
            everyFile = arg.startsWith("++");
            const rest = arg.slice(everyFile ? 2 : 1);
            startLine = 1;
            startSearch = undefined;
            if (rest.startsWith("/")) {
              startSearch = rest.slice(1);
            } else if (rest === "G") {
              startLine = Infinity;
            } else if (/^\d+$/.test(rest)) {
              startLine = Math.max(1, Number.parseInt(rest, 10));
            } else {
              await writeText(context.stderr, `${name}: unsupported command: ${arg}\n`);
              return { exitCode: 1 };
            }
            continue;
          }
          if (!endOfOptions && arg.startsWith("--")) {
            if (name === "more" && (arg === "--lines" || arg.startsWith("--lines="))) {
              const value = arg === "--lines" ? args[++i] : arg.slice(8);
              if (value === undefined || !/^\+?\d+$/u.test(value) || Number(value) > 65535) {
                await writeText(context.stderr, `${name}: numeric value required after --lines\n`);
                return { exitCode: 1 };
              }
            }
            else if (arg === "--LINE-NUMBERS") lineNumbers = true;
            else if (arg === "--line-numbers") lineNumbers = false;
            else if (arg === "--squeeze-blank-lines" || (name === "more" && arg === "--squeeze")) squeezeBlank = true;
            else if (arg === "--ignore-case") ignoreCase = "smart";
            else if (arg === "--IGNORE-CASE") ignoreCase = "always";
            else if (arg === "--pattern" || arg.startsWith("--pattern=")) {
              startSearch = arg === "--pattern" ? args[++i] : arg.slice(10);
              if (startSearch === undefined) {
                await writeText(context.stderr, `${name}: pattern required after --pattern\n`);
                return { exitCode: 1 };
              }
            } else if (!LESS_DISPLAY_OPTIONS.has(arg)) {
              await writeText(context.stderr, `${name}: unsupported option: ${arg}\n`);
              return { exitCode: 1 };
            }
            continue;
          }
          if (!endOfOptions && name === "less" && arg.startsWith("-+")) {
            for (const option of arg.slice(2)) {
              if (option === "N" || option === "n") lineNumbers = false;
              else if (option === "s") squeezeBlank = false;
              else if (option === "i" || option === "I") ignoreCase = false;
              else if (option === "p") startSearch = undefined;
              else if (!LESS_SIMPLE_FLAGS.has(option)) {
                await writeText(context.stderr, `${name}: unsupported option: ${arg}\n`);
                return { exitCode: 1 };
              }
            }
            continue;
          }
          if (!endOfOptions && arg.startsWith("-") && arg.length > 1) {
            if (name === "more" && [...arg.slice(1)].every(character => "0123456789".includes(character))) continue;
            for (let j = 1; j < arg.length; j++) {
              const ch = arg[j]!;
              if (name === "more" && ch === "h") {
                await writeText(context.stdout, usage);
                return { exitCode: 0 };
              }
              if (ch === "N") lineNumbers = true;
              else if (ch === "n" && name === "less") lineNumbers = false;
              else if (ch === "s") squeezeBlank = true;
              else if (ch === "i") ignoreCase = "smart";
              else if (ch === "I") ignoreCase = "always";
              else if (ch === "p") {
                if (name === "more") continue;
                startSearch = j < arg.length - 1 ? arg.slice(j + 1) : args[++i];
                if (startSearch === undefined) {
                  await writeText(context.stderr, `${name}: pattern required after -p\n`);
                  return { exitCode: 1 };
                }
                break;
              } else if ("Pxz".includes(ch) || (ch === "n" && name === "more")) {
                const value = j < arg.length - 1 ? arg.slice(j + 1) : args[++i];
                if (value === undefined || (ch === "n" ? !/^\+?\d+$/u.test(value) || Number(value) > 65535
                  : ch !== "P" && !(ch === "x" ? /^\d+(,\d+)*$/u : /^[+-]?\d+$/u).test(value))) {
                  await writeText(context.stderr, `${name}: numeric value required after -${ch}\n`);
                  return { exitCode: 1 };
                }
                break;
              } else if (!LESS_SIMPLE_FLAGS.has(ch) && !(name === "more" && ch === "l")) {
                await writeText(context.stderr, `${name}: unsupported option: -${ch}\n`);
                return { exitCode: 1 };
              }
            }
            continue;
          }
          // MORE supplies options only; its operands do not select input files.
          if (name === "less" || args === commandArgs) files.push(arg);
        }
      }

      if (files.length === 0) files.push("-");

      try {
        const passThrough = !lineNumbers && !squeezeBlank && startLine === 1 && !startSearch;
        const decoder = startSearch ? searchDecoder(name === "less" ? context.env
          : { ...context.env, LESSCHARSET: "", LESSCHARDEF: "" }) : undefined;
        let exitCode = 0;
        let fileError = false;
        const fileChunks = async function* (file: string): AsyncGenerator<Uint8Array> {
          try {
            yield* readInput ? readInput(file) : readFuseFileStream(context.fs, pathPosix.resolve(context.cwd, file), {
              signal: context.signal, chunkSize: Math.min(65536, maxBytes - inputBytes + 1),
              // Read one byte past the allowance so admission keeps the original budget failure.
              endExclusive: Math.min(Number.MAX_SAFE_INTEGER, maxBytes - inputBytes + 1),
            });
          } catch (err) {
            context.signal.throwIfAborted();
            if (!(err instanceof FsError)) throw err;
            await writeText(context.stderr, `${name}: ${file}: ${err.message}\n`);
            exitCode = 1;
            fileError = true;
          }
        };
        const writeBanner = async (file: string): Promise<void> => {
          // UTF-16 text plus the worst-case UTF-8 encoding, including the frame.
          const release = context.memoryBudget?.reserve(5 * (file.length + 31));
          try {
            await writeBytes(context.stdout, textEncoder.encode(`::::::::::::::\n${file}\n::::::::::::::\n`), context.signal);
          } finally { release?.(); }
        };
        let stdin = context.stdin;
        for (let fileIndex = 0; fileIndex < files.length; fileIndex++) {
          const file = files[fileIndex]!;
          fileError = false;
          let banner = name === "more" && files.length > 1;
          const source = file === "-" && !readInput ? stdin : fileChunks(file);
          if (file === "-" && !readInput) stdin = toByteSource("");
          if (passThrough) {
            let quantum = 0;
            let chunksRead = 0;
            for await (const chunk of readBytes(source, context.signal)) {
              admit(chunk.byteLength);
              if (banner) { await writeBanner(file); banner = false; }
              await writeBytes(context.stdout, chunk, context.signal);
              quantum += Math.max(1, chunk.byteLength);
              if (quantum >= 16384 || ++chunksRead >= 128) { quantum = 0; chunksRead = 0; await yieldTurn(context.signal); }
            }
            if (banner && !fileError) await writeBanner(file);
            continue;
          }
          for await (const bytes of readSourceBytes(source, context, admit, maxBytes)) {
            if (fileError && !bytes.length) continue;
            if (banner) await writeBanner(file);
            const select = name === "more" || everyFile || fileIndex === 0;
            let lines = bytes.length ? 1 : 0;
            let start = 0;
            for (let index = 0; index < bytes.length - 1; index++) {
              if ((index & 16383) === 0) await yieldTurn(context.signal);
              if (bytes[index] === 10) {
                lines++;
                if (select && (startLine === Infinity || lines === startLine)) start = index + 1;
              }
            }

            let startIdx = select ? startLine === Infinity ? Math.max(0, lines - 1) : Math.max(0, startLine - 1) : 0;
            if (select && startSearch) {
              const pattern = new Pattern(startSearch, name === "less",
                ignoreCase === "always" || (ignoreCase === "smart" && startSearch === startSearch.toLowerCase()));
              const budget = new Budget(context, { maxSteps: Infinity, maxBufferBytes: Infinity });
              let found = -1;
              let offset = 0;
              for (let index = 0; index < lines; index++) {
                context.signal.throwIfAborted();
                if ((index & 127) === 0) await yieldTurn(context.signal);
                const end = index + 1 < lines ? bytes.indexOf(10, offset) + 1 : bytes.length;
                const line = bytes.subarray(offset, bytes[end - 1] === 10 ? end - 1 : end);
                const releaseText = line.length ? context.memoryBudget?.reserve(2 * line.length) : undefined;
                try {
                  let text = "";
                  if (decoder) text = decoder.decode(line);
                  else for (let i = 0; i < line.length; i++) {
                    if ((i & 16383) === 0) await yieldTurn(context.signal);
                    text += String.fromCharCode(line[i]!);
                  }
                  if (await pattern.find(text, budget) !== undefined) { found = index; start = offset; break; }
                } finally { releaseText?.(); }
                offset = end;
              }
              if (found >= 0) startIdx = found;
              else {
                await writeText(context.stderr, `${name}: Pattern not found\n`);
                exitCode = 1;
              }
            }

            let prevBlank = false;
            for (let idx = startIdx; idx < lines; idx++) {
              context.signal.throwIfAborted();
              if ((idx & 127) === 0) await yieldTurn(context.signal);
              const end = idx + 1 < lines ? bytes.indexOf(10, start) + 1 : bytes.length;
              const line = bytes.subarray(start, end);
              start = end;
              const isBlank = line.length === 1 && line[0] === 10;
              if (squeezeBlank && isBlank && prevBlank) continue;
              prevBlank = isBlank;
              if (lineNumbers) {
                // Admit the decimal string, padding, prefix and encoded bytes.
                const releasePrefix = context.memoryBudget?.reserve(5 * (Math.max(6, Math.floor(Math.log10(idx + 1)) + 1) + 2));
                try {
                  await writeBytes(context.stdout, textEncoder.encode(`${String(idx + 1).padStart(6, " ")}  `), context.signal);
                } finally { releasePrefix?.(); }
              }
              await writeBytes(context.stdout, line, context.signal);
            }
          }
        }
        return { exitCode };
      } catch (error) {
        context.signal.throwIfAborted();
        if (!(error instanceof PublicDiagnostic)) throw error;
        await writeText(context.stderr, `${name}: ${error.message}\n`);
        return { exitCode: 1 };
      }
    },
  };
}

const syncLessDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
// Terminal display flags are accepted without changing noninteractive output.
const LESS_DISPLAY_OPTIONS = new Set([
  "--quit-if-one-screen", "--raw-control-chars", "--RAW-CONTROL-CHARS", "--no-init", "--chop-long-lines",
  "--quiet", "--QUIET", "--quit-at-eof", "--QUIT-AT-EOF",
]);
const LESS_LONG_OPTIONS = [
  "--help", "--version", "--line-numbers", "--LINE-NUMBERS", "--squeeze-blank-lines",
  "--ignore-case", "--IGNORE-CASE", "--pattern", ...LESS_DISPLAY_OPTIONS,
];

function matchingLongOptions(arg: string, name: "less" | "more"): string[] {
  const equals = arg.indexOf("=");
  const prefix = equals < 0 ? arg : arg.slice(0, equals);
  const lower = prefix.toLowerCase();
  const options = name === "more" ? [...LESS_LONG_OPTIONS, "--lines", "--squeeze"] : LESS_LONG_OPTIONS;
  const matches = options.filter(option => option === option.toLowerCase() && option.startsWith(lower));
  // Exact names win over longer names, e.g. more's --squeeze.
  const exact = matches.find(option => option === lower);
  return (exact ? [exact] : matches).map(option => {
    if (prefix[2] !== lower[2] && options.includes(option.toUpperCase())) option = option.toUpperCase();
    return option + (equals < 0 ? "" : arg.slice(equals));
  });
}
const LESS_SIMPLE_FLAGS = new Set(["N", "s", "F", "R", "X", "S", "i", "I", "q", "Q", "e", "E", "m", "M", "w", "W", "c", "d", "f", "u", "n", "G", "g", "J", "K", "L", "r", "U", "V"]);

export function evalSyncLess(
  stdinBytes: Uint8Array | undefined,
  args: readonly string[],
  readFile?: (path: string) => Uint8Array | undefined,
): string | undefined {
  let lineNumbers = false;
  let squeezeBlank = false;
  let startLine = 1;
  let everyFile = false;
  let startSearch: string | undefined;
  const files: string[] = [];
  let parsingFlags = true;

  for (let i = 0; i < args.length; i++) {
    let arg = args[i]!;
    if (parsingFlags && arg === "--") {
      parsingFlags = false;
      continue;
    }
    if (parsingFlags && arg.startsWith("--")) {
      const matches = matchingLongOptions(arg, "less");
      if (matches.length !== 1) return undefined;
      arg = matches[0]!;
    }
    if (parsingFlags && arg.startsWith("+")) {
      everyFile = arg.startsWith("++");
      const rest = arg.slice(everyFile ? 2 : 1);
      startLine = 1;
      startSearch = undefined;
      if (rest.startsWith("/")) {
        startSearch = rest.slice(1);
      } else if (rest === "G") {
        startLine = Infinity;
      } else if (/^\d+$/u.test(rest)) {
        startLine = Math.max(1, Number.parseInt(rest, 10));
      } else {
        return undefined;
      }
      continue;
    }
    if (parsingFlags && arg.startsWith("--")) {
      if (arg === "--LINE-NUMBERS") lineNumbers = true;
      else if (arg === "--line-numbers") lineNumbers = false;
      else if (arg === "--squeeze-blank-lines") squeezeBlank = true;
      else if (arg === "--ignore-case" || arg === "--IGNORE-CASE") continue;
      else if (arg === "--pattern" || arg.startsWith("--pattern=")) {
        const pat = arg === "--pattern" ? args[++i] : arg.slice(10);
        if (pat === undefined) return undefined;
        startSearch = pat;
      } else if (LESS_DISPLAY_OPTIONS.has(arg)) {
        // pass-through
      } else {
        return undefined;
      }
      continue;
    }
    if (parsingFlags && arg.startsWith("-") && arg !== "-") {
      for (let j = 1; j < arg.length; j++) {
        const ch = arg[j]!;
        if (ch === "p") {
          startSearch = j < arg.length - 1 ? arg.slice(j + 1) : args[++i];
          if (startSearch === undefined) return undefined;
          break;
        }
        if ("Pxz".includes(ch)) {
          const value = j < arg.length - 1 ? arg.slice(j + 1) : args[++i];
          if (value === undefined || (ch !== "P" && !(ch === "x" ? /^\d+(,\d+)*$/u : /^[+-]?\d+$/u).test(value))) return undefined;
          break;
        }
        if (ch === "n") { lineNumbers = false; continue; }
        if (ch === "i" || ch === "I") continue;
        if (!LESS_SIMPLE_FLAGS.has(ch) || ch === "V") return undefined;
        if (ch === "N") lineNumbers = true;
        else if (ch === "s") squeezeBlank = true;
      }
      continue;
    }
    files.push(arg);
  }

  if (startSearch) return undefined;
  const chunks: string[] = [];
  if (files.length === 0) {
    if (!stdinBytes || stdinBytes.includes(0)) return undefined;
    try { chunks.push(syncLessDecoder.decode(stdinBytes)); } catch { return undefined; }
  } else {
    let stdinUsed = false;
    for (let i = 0; i < files.length; i++) {
      const f = files[i]!;
      if (f === "-") {
        if (!stdinBytes || stdinBytes.includes(0)) return undefined;
        if (stdinUsed) continue;
        stdinUsed = true;
        try { chunks.push(syncLessDecoder.decode(stdinBytes)); } catch { return undefined; }
      } else {
        const b = readFile ? readFile(f) : undefined;
        if (!b || b.includes(0)) return undefined;
        try { chunks.push(syncLessDecoder.decode(b)); } catch { return undefined; }
      }
    }
  }
  if (!lineNumbers && !squeezeBlank && startLine === 1) return chunks.join("");
  let out = "";
  for (let fileIndex = 0; fileIndex < chunks.length; fileIndex++) {
    const text = chunks[fileIndex]!;
    if (!text) continue;
    const hasTrailingNewline = text.endsWith("\n");
    const rawLines = text.split("\n");
    if (hasTrailingNewline) rawLines.pop();
    const select = everyFile || fileIndex === 0;
    const startIdx = select ? startLine === Infinity ? Math.max(0, rawLines.length - 1) : Math.max(0, startLine - 1) : 0;
    let prevBlank = false;
    for (let idx = startIdx; idx < rawLines.length; idx++) {
      const line = rawLines[idx]!;
      const isBlank = line.length === 0;
      if (squeezeBlank && isBlank && prevBlank) continue;
      prevBlank = isBlank;
      const prefix = lineNumbers ? `${String(idx + 1).padStart(6, " ")}  ` : "";
      const isLast = idx === rawLines.length - 1;
      out += prefix + line + (!isLast || hasTrailingNewline ? "\n" : "");
    }
  }
  return out;
}

import { syncCommandEvaluators } from "safe-bash-contracts/runtime-control";
syncCommandEvaluators.evalSyncLess = evalSyncLess;
