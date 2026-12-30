import { readFuseFileStream, realpathFusePath } from "@poe-code/safe-fs/runtime-core";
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
  source: ByteSource, context: CommandContext, admit: (bytes: number) => void, maxBytes: number, checkpoint: () => void,
): AsyncGenerator<Uint8Array> {
  let bytes = new Uint8Array(0);
  let release: (() => void) | undefined;
  let total = 0;
  let quantum = 0;
  let chunksRead = 0;
  try {
    checkpoint();
    for await (const chunk of readBytes(source, context.signal)) {
      admit(chunk.byteLength);
      checkpoint();
      const needed = total + chunk.byteLength;
      if (needed > bytes.length) {
        const capacity = Math.min(maxBytes, Math.max(needed, bytes.length * 2));
        const releaseNext = context.memoryBudget?.reserve(capacity);
        let next: Uint8Array<ArrayBuffer>;
        try {
          next = new Uint8Array(capacity);
          for (let offset = 0; offset < total; offset += 16384) {
            checkpoint();
            next.set(bytes.subarray(offset, Math.min(total, offset + 16384)), offset);
            await yieldTurn(context.signal);
          }
          checkpoint();
        } catch (error) {
          releaseNext?.();
          throw error;
        }
        bytes = next;
        release?.();
        release = releaseNext;
      }
      for (let offset = 0; offset < chunk.length; offset += 16384) {
        checkpoint();
        bytes.set(chunk.subarray(offset, offset + 16384), total + offset);
        if (offset + 16384 < chunk.length) await yieldTurn(context.signal);
      }
      total = needed;
      quantum += Math.max(1, chunk.byteLength);
      if (quantum >= 16384 || ++chunksRead >= 128) { quantum = 0; chunksRead = 0; await yieldTurn(context.signal); }
      checkpoint();
    }
    checkpoint();
    // Keep the buffer admitted until formatting and the downstream writes finish.
    yield bytes.subarray(0, total);
  } finally { release?.(); }
}

async function lineEnd(bytes: Uint8Array, start: number, signal: AbortSignal, checkpoint: () => void): Promise<number> {
  for (let offset = start; offset < bytes.length; offset += 16384) {
    checkpoint();
    const newline = bytes.subarray(offset, offset + 16384).indexOf(10);
    if (newline >= 0) return offset + newline + 1;
    await yieldTurn(signal);
  }
  checkpoint();
  return bytes.length;
}

export function createPagerCommand(name: "less" | "more", options: LessCommandsOptions = {}, readInput?: (file: string) => ByteSource): CommandDefinition {
  const limits = settings(options);
  return {
    name,
    description: `Non-interactive ${name} pager pass-through`,
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context: CommandContext): Promise<CommandResult> {
      // Budget failures belong to the caller, even when they are diagnostics.
      let budgetFailed = false;
      const checkpoint = (): void => {
        context.signal.throwIfAborted();
        try { context.checkBudget?.(); }
        catch (error) { budgetFailed = true; throw error; }
      };
      checkpoint();
      let inputBytes = 0;
      const admit = (bytes: number): void => {
        checkpoint();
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
      let startSearch: string | undefined;
      let everyCommand: { startLine: number; startSearch: string | undefined } | undefined;
      const files: string[] = [];
      const registeredFiles = new Set<string>();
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
            const everyFile = arg.startsWith("++");
            const rest = arg.slice(everyFile ? 2 : 1);
            let line = 1;
            let search: string | undefined;
            if (rest.startsWith("/")) {
              search = rest.slice(1);
            } else if (rest === "G") {
              line = Infinity;
            } else if (/^\d+$/.test(rest)) {
              line = Math.max(1, Number.parseInt(rest, 10));
            } else {
              await writeText(context.stderr, `${name}: unsupported command: ${arg}\n`);
              return { exitCode: 1 };
            }
            if (everyFile && name === "less") everyCommand = { startLine: line, startSearch: search };
            else { startLine = line; startSearch = search; }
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
      // less queues ++ after first-file startup input, regardless of argument order.
      if (everyCommand) ({ startLine, startSearch } = everyCommand);

      try {
        const passThrough = !lineNumbers && !squeezeBlank && startLine === 1 && !startSearch;
        const decoder = startSearch ? searchDecoder(name === "less" ? context.env
          : { ...context.env, LESSCHARSET: "", LESSCHARDEF: "" }) : undefined;
        if (name === "more" && startSearch && !decoder && /[\u0080-\uffff]/u.test(startSearch)) {
          // More receives UTF-8 argument bytes, just like its input. Preserve
          // ASCII BRE syntax while representing each byte as one character.
          let pattern = "";
          for (const byte of textEncoder.encode(startSearch)) pattern += String.fromCharCode(byte);
          startSearch = pattern;
        }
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
          checkpoint();
          // UTF-16 text plus the worst-case UTF-8 encoding, including the frame.
          const release = context.memoryBudget?.reserve(5 * (file.length + 31));
          try {
            await writeBytes(context.stdout, textEncoder.encode(`::::::::::::::\n${file}\n::::::::::::::\n`), context.signal);
            checkpoint();
          } finally { release?.(); }
        };
        let stdin = context.stdin;
        for (let fileIndex = 0; fileIndex < files.length; fileIndex++) {
          checkpoint();
          const file = files[fileIndex]!;
          if (name === "less") {
            let key = file === "-" ? file : pathPosix.resolve(context.cwd, file);
            if (file !== "-") {
              try { key = await realpathFusePath(context.fs, key, { signal: context.signal }); }
              catch (error) {
                context.signal.throwIfAborted();
                // Keep unreadable files and callback-only inputs for the normal reader.
                if (!(error instanceof FsError)) throw error;
              }
              checkpoint();
            }
            if (registeredFiles.has(key)) continue;
            registeredFiles.add(key);
          }
          fileError = false;
          let banner = name === "more" && (file !== "-" || files.length > 1);
          const source = file === "-" && !readInput ? stdin : fileChunks(file);
          if (file === "-" && !readInput) stdin = toByteSource("");
          if (passThrough) {
            let quantum = 0;
            let chunksRead = 0;
            for await (const chunk of readBytes(source, context.signal)) {
              admit(chunk.byteLength);
              if (banner) { await writeBanner(file); banner = false; }
              checkpoint();
              await writeBytes(context.stdout, chunk, context.signal);
              quantum += Math.max(1, chunk.byteLength);
              if (quantum >= 16384 || ++chunksRead >= 128) { quantum = 0; chunksRead = 0; await yieldTurn(context.signal); }
              checkpoint();
            }
            checkpoint();
            if (banner && !fileError) await writeBanner(file);
            continue;
          }
          for await (const bytes of readSourceBytes(source, context, admit, maxBytes, checkpoint)) {
            if (fileError && !bytes.length) continue;
            if (banner) await writeBanner(file);
            const select = name === "more" || everyCommand !== undefined || fileIndex === 0;
            let lines = bytes.length ? 1 : 0;
            let start = 0;
            for (let index = 0; index < bytes.length - 1; index++) {
              if ((index & 16383) === 0) { await yieldTurn(context.signal); checkpoint(); }
              if (bytes[index] === 10) {
                lines++;
                if (select && (startLine === Infinity || lines === startLine)) start = index + 1;
              }
            }

            let startIdx = select ? startLine === Infinity ? Math.max(0, lines - 1) : Math.max(0, startLine - 1) : 0;
            if (select && startSearch) {
              checkpoint();
              const pattern = new Pattern(startSearch, name === "less",
                ignoreCase === "always" || (ignoreCase === "smart" && startSearch === startSearch.toLowerCase()),
                "sed", "", {}, decoder?.encoding === "utf-8");
              const budget = new Budget(context, { maxSteps: Infinity, maxBufferBytes: Infinity });
              let found = -1;
              let offset = 0;
              for (let index = 0; index < lines; index++) {
                if ((index & 127) === 0) await yieldTurn(context.signal);
                checkpoint();
                const end = index + 1 < lines ? await lineEnd(bytes, offset, context.signal, checkpoint) : bytes.length;
                const line = bytes.subarray(offset, bytes[end - 1] === 10 ? end - 1 : end);
                const releaseText = line.length ? context.memoryBudget?.reserve(2 * line.length) : undefined;
                try {
                  let text = "";
                  for (let offset = 0; offset < line.length; offset += 16384) {
                    await yieldTurn(context.signal);
                    checkpoint();
                    const part = line.subarray(offset, offset + 16384);
                    if (decoder) text += decoder.decode(part, { stream: true });
                    else text += String.fromCharCode(...part);
                  }
                  checkpoint();
                  if (decoder) text += decoder.decode();
                  checkpoint();
                  const match = await pattern.find(text, budget);
                  checkpoint();
                  if (match !== undefined) { found = index; start = offset; break; }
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
              if ((idx & 127) === 0) await yieldTurn(context.signal);
              checkpoint();
              const end = idx + 1 < lines ? await lineEnd(bytes, start, context.signal, checkpoint) : bytes.length;
              const line = bytes.subarray(start, end);
              start = end;
              const isBlank = (line.length === 1 && line[0] === 10)
                || (line.length === 2 && line[0] === 13 && line[1] === 10);
              if (squeezeBlank && isBlank && prevBlank) continue;
              prevBlank = isBlank;
              checkpoint();
              if (lineNumbers) {
                // Admit the decimal string, padding, prefix and encoded bytes.
                const releasePrefix = context.memoryBudget?.reserve(5 * (Math.max(6, Math.floor(Math.log10(idx + 1)) + 1) + 2));
                try {
                  await writeBytes(context.stdout, textEncoder.encode(`${String(idx + 1).padStart(6, " ")}  `), context.signal);
                } finally { releasePrefix?.(); }
              }
              checkpoint();
              await writeBytes(context.stdout, line, context.signal);
              checkpoint();
            }
          }
        }
        checkpoint();
        return { exitCode };
      } catch (error) {
        if (budgetFailed) throw error;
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
  let startSearch: string | undefined;
  let everyCommand: { startLine: number; startSearch: string | undefined } | undefined;
  const files = new Set<string>();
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
      const everyFile = arg.startsWith("++");
      const rest = arg.slice(everyFile ? 2 : 1);
      let line = 1;
      let search: string | undefined;
      if (rest.startsWith("/")) {
        search = rest.slice(1);
      } else if (rest === "G") {
        line = Infinity;
      } else if (/^\d+$/u.test(rest)) {
        line = Math.max(1, Number.parseInt(rest, 10));
      } else {
        return undefined;
      }
      if (everyFile) everyCommand = { startLine: line, startSearch: search };
      else { startLine = line; startSearch = search; }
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
    files.add(arg);
  }

  if (everyCommand) ({ startLine, startSearch } = everyCommand);
  if (startSearch) return undefined;
  const chunks: string[] = [];
  if (files.size === 0) {
    if (!stdinBytes || stdinBytes.includes(0)) return undefined;
    try { chunks.push(syncLessDecoder.decode(stdinBytes)); } catch { return undefined; }
  } else {
    for (const f of files) {
      if (f === "-") {
        if (!stdinBytes || stdinBytes.includes(0)) return undefined;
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
    const select = everyCommand !== undefined || fileIndex === 0;
    const startIdx = select ? startLine === Infinity ? Math.max(0, rawLines.length - 1) : Math.max(0, startLine - 1) : 0;
    let prevBlank = false;
    for (let idx = startIdx; idx < rawLines.length; idx++) {
      const line = rawLines[idx]!;
      const isLast = idx === rawLines.length - 1;
      const isBlank = line.length === 0 || (line === "\r" && (!isLast || hasTrailingNewline));
      if (squeezeBlank && isBlank && prevBlank) continue;
      prevBlank = isBlank;
      const prefix = lineNumbers ? `${String(idx + 1).padStart(6, " ")}  ` : "";
      out += prefix + line + (!isLast || hasTrailingNewline ? "\n" : "");
    }
  }
  return out;
}

import { syncCommandEvaluators } from "safe-bash-contracts/runtime-control";
syncCommandEvaluators.evalSyncLess = evalSyncLess;
