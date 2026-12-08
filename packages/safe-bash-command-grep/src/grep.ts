import { latin1Bytes, latin1Text } from "safe-bash-io-engine/byte-encoding";
import { shellValueByteLength } from "safe-bash-contracts/value";
import { PublicDiagnostic } from "safe-bash-contracts/public-diagnostic";
import { tryReadMemoryFileViewSync } from "@poe-code/safe-fs/core";
import { assertCommandRequirements } from "safe-bash-contracts/command-requirements";
import { hasYieldCheckpoint, yieldTurn } from "safe-bash-contracts/yield";
import { chargeRuntimeFileSystemOperation, getRuntimeBackingFileSystem } from "safe-bash-contracts/runtime-control";
import { EreLedger } from "safe-bash-regex-engine/ere/limits";
import { validateUtf8 } from "safe-bash-regex-engine/utf8";
import { FsError, type ByteSource, type CommandDefinition } from "safe-bash-contracts";
import { builtInDirectContextExecutors, RETURN_EXIT_ONE, RETURN_EXIT_TWO, RETURN_EXIT_ZERO, bufferLimit as internalBufferLimit, diagnostic, encoder, input, integer, lines, options as parseOptions, output, outputRange, pathOf, RESOLVED_EXIT_ONE, RESOLVED_EXIT_ZERO, UsageError, value, type Line } from "safe-bash-io-engine/internal";
import { RecordBuffer } from "safe-bash-io-engine/record-buffer";
import { RegexExecutor, RegexExecutionError, withRegexSession } from "safe-bash-regex-engine/execution/portable";
import { inProcessRegexProviders, trustedInputRows, type GrepDescriptor } from "safe-bash-regex-engine/execution/protocol";
import { prepareErgonomicRegex, type ErgonomicVmMatcher } from "safe-bash-search-engine/ergonomic-regex";
import { SearchError } from "safe-bash-search-engine/options";
import { grepRequirements, requiredFileInput } from "safe-bash-io-engine/commands/search/requirements";
import { grepFiles } from "./grep-files.js";

const SINGLE_FILE_OPERAND: readonly string[] = ["file"];

export interface GrepLimits {
  readonly maxPatterns?: number | undefined;
  readonly maxPatternBytes?: number | undefined;
  readonly maxLineBytes?: number | undefined;
  readonly maxContextBytes?: number | undefined;
  readonly maxFileBytes?: number | undefined;
  readonly ergonomicRegex?: boolean;
}


interface GrepLine extends Line {
  readonly all: boolean;
  chunk?: Uint8Array;
  start?: number;
  searchEnd?: number;
}
class PooledGrepLine implements GrepLine {
  chunk!: Uint8Array;
  start = 0;
  searchEnd = 0;
  all = false;
  terminated = true;
  private _bytes: Uint8Array | undefined;
  reset(chunk: Uint8Array, start: number, searchEnd: number, all: boolean, terminated: boolean): this {
    this.chunk = chunk;
    this.start = start;
    this.searchEnd = searchEnd;
    this.all = all;
    this.terminated = terminated;
    this._bytes = undefined;
    return this;
  }
  get bytes(): Uint8Array {
    return this._bytes ??= this.chunk.subarray(this.start, this.searchEnd);
  }
}
const EMPTY_GREP_ROWS: readonly GrepLine[] = Object.freeze([]);
trustedInputRows.add(EMPTY_GREP_ROWS);
const syncResolved = Symbol.for("safe-bash.syncResolved");
function isSyncResolved(promise: unknown): boolean {
  return Boolean(promise && typeof promise === "object" && (promise as Record<symbol, unknown>)[syncResolved]);
}
const NEWLINE_BYTES = new Uint8Array([10]);
const NUL_BYTES = new Uint8Array([0]);
const SINGLE_STDIN_FILE: readonly { name: string; nested: boolean }[] = Object.freeze([Object.freeze({ name: "-", nested: false })]);
export const GREP_SHORT_OPTIONS = "GEFPivnclLqhHowxae:f:m:szA:B:C:bZrRd:D:ITV";
export const GREP_LONG_OPTIONS: Readonly<Record<string, string | false>> = Object.freeze({
  color: "color:", colour: "color:", "binary-files": "binary-files:", binary: false,
  label: "label:", "initial-tab": "T", "group-separator": "group-separator:", help: false, version: "V",
  "basic-regexp": "G", "extended-regexp": "E", "fixed-strings": "F", "perl-regexp": "P", "ignore-case": "i",
  "invert-match": "v", "line-number": "n", count: "c", "files-with-matches": "l",
  "files-without-match": "L", quiet: "q", silent: "q", "no-filename": "h", "with-filename": "H",
  "only-matching": "o", "word-regexp": "w", "line-regexp": "x", regexp: "e", file: "f",
  "max-count": "m", "no-messages": "s", text: "a", "null-data": "z", "after-context": "A",
  "before-context": "B", context: "C", "byte-offset": "b", null: "Z", recursive: "r",
  "dereference-recursive": "R", directories: "d", devices: "D", "line-buffered": false,
  "no-group-separator": false, "no-ignore-case": false, include: "include:", exclude: "exclude:",
  "exclude-from": "exclude-from:", "exclude-dir": "exclude-dir:",
});

async function forEachGrepLineBatch(
  source: ByteSource,
  separator: number,
  maxLineBytes: number,
  maxRecords: () => number,
  all = false,
  onBatch: (batch: GrepLine[], endOfChunk: boolean) => Promise<boolean> | boolean,
): Promise<void> {
  // This pool belongs to one invocation, including all of its suspended batches.
  const grepLinePool: PooledGrepLine[] = [];
  const lineLimit = Math.min(internalBufferLimit, maxLineBytes);
  let pending: RecordBuffer | undefined;
  let fallbackBatch: GrepLine[] | undefined;
  let poolCount = 0;
  let bytes = 0;
  const iter = source[Symbol.asyncIterator]() as AsyncIterator<Uint8Array> & {
    tryNextSync?: () => IteratorResult<Uint8Array> | undefined;
    syncReturn?: () => void;
  };
  const canTrySync = typeof iter.tryNextSync === "function";
  let done = false;
  try {
    while (true) {
      let step = canTrySync ? iter.tryNextSync!() : undefined;
      if (step === undefined) step = await iter.next();
      if (step.done) {
        done = true;
        break;
      }
      const chunk = step.value;
      let start = 0;
      while (start < chunk.length) {
        const end = chunk.indexOf(separator, start);
        if (end < 0) break;
        let lineLen: number;
        const maxRec = maxRecords();
        if ((!pending || pending.size === 0) && !fallbackBatch && poolCount < 128 && maxRec <= 128) {
          const tailLength = end - start;
          if (tailLength > lineLimit) {
            throw new FsError("EFBIG", { message: "line buffer limit exceeded" });
          }
          lineLen = tailLength;
          (grepLinePool[poolCount++] ??= new PooledGrepLine()).reset(chunk, start, end, all, true);
        } else {
          if (!fallbackBatch) {
            fallbackBatch = [];
            trustedInputRows.add(fallbackBatch);
            for (let i = 0; i < poolCount; i++) {
              const line = grepLinePool[i]!;
              fallbackBatch.push({ bytes: line.bytes, all: line.all, terminated: line.terminated });
            }
            poolCount = 0;
          }
          let line: GrepLine;
          if (!pending || pending.size === 0) {
            const tailLength = end - start;
            if (tailLength > lineLimit) {
              throw new FsError("EFBIG", { message: "line buffer limit exceeded" });
            }
            lineLen = tailLength;
            line = { bytes: chunk.subarray(start, end), all, terminated: true };
          } else {
            const finished = pending.finish(undefined, chunk, start, end);
            lineLen = finished.length;
            line = {
              bytes: finished,
              all,
              terminated: true,
            };
          }
          fallbackBatch.push(line);
        }
        start = end + 1;
        bytes += lineLen;
        const next = chunk.indexOf(separator, start);
        const currentCount = fallbackBatch ? fallbackBatch.length : poolCount;
        if (
          currentCount >= maxRec ||
          bytes >= 64 * 1024 ||
          next < 0 ||
          bytes + next - start > 64 * 1024 ||
          next - start > maxLineBytes
        ) {
          const activeBatch = fallbackBatch ?? grepLinePool.slice(0, poolCount);
          trustedInputRows.add(activeBatch);
          const cont = onBatch(activeBatch, next < 0);
          const keepGoing = cont instanceof Promise ? await cont : cont;
          if (fallbackBatch) fallbackBatch.length = 0;
          else poolCount = 0;
          bytes = 0;
          if (!keepGoing) return;
        }
      }
      if (start < chunk.length) {
        (pending ??= new RecordBuffer(lineLimit)).append(chunk, start);
      }
    }
    if (pending && pending.size) {
      if (!fallbackBatch) {
        fallbackBatch = [];
        trustedInputRows.add(fallbackBatch);
        for (let i = 0; i < poolCount; i++) {
          const line = grepLinePool[i]!;
          fallbackBatch.push({ bytes: line.bytes, all: line.all, terminated: line.terminated });
        }
        poolCount = 0;
      }
      fallbackBatch.push({ bytes: pending.finish(), all, terminated: false });
    }
    const finalBatch = fallbackBatch && fallbackBatch.length > 0
      ? fallbackBatch
      : poolCount > 0 ? grepLinePool.slice(0, poolCount) : undefined;
    if (finalBatch) {
      trustedInputRows.add(finalBatch);
      const cont = onBatch(finalBatch, true);
      if (cont instanceof Promise) await cont;
    }
  } finally {
    if (!done) {
      if (typeof iter.syncReturn === "function") iter.syncReturn();
      else await iter.return?.();
    }
    pending?.clear();
  }
}

function isSimpleAsciiLiteralChar(c: number): boolean {
  if (c < 32 || c > 126) return false;
  switch (c) {
    case 36: // $
    case 40: // (
    case 41: // )
    case 42: // *
    case 43: // +
    case 46: // .
    case 63: // ?
    case 91: // [
    case 92: // \
    case 93: // ]
    case 94: // ^
    case 123: // {
    case 124: // |
    case 125: // }
      return false;
    default:
      return true;
  }
}

function hasNulOrNonAscii(buf: Uint8Array, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    const b = buf[i]!;
    if (b === 0 || b >= 128) return true;
  }
  return false;
}

async function isBinarySubject(bytes: Uint8Array, ledger: EreLedger, signal: AbortSignal): Promise<boolean> {
  try {
    await validateUtf8(bytes, ledger, signal);
    return false;
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof PublicDiagnostic)) throw error;
    return true;
  }
}

function tryFastGrepAscii(
  context: Parameters<CommandDefinition["execute"]>[0],
  limits: GrepLimits,
  pat: string,
  fileArg: string | undefined,
  anchoredStart: boolean,
): Promise<{ exitCode: number }> {
  if (fileArg !== undefined && fileArg !== "-") {
    const fastBacking = (context as { _fastMemoryBackingFs?: import("safe-bash-contracts").FileSystem })._fastMemoryBackingFs;
    const path = pathOf(context, fileArg);
    const backing = fastBacking ?? getRuntimeBackingFileSystem(context.fs) ?? context.fs;
    if (
      !context.fs.fuse && backing !== undefined &&
      backing.capabilitiesFor === undefined &&
      path !== "/dev" &&
      !path.startsWith("/dev/") &&
      (fastBacking !== undefined || (context.fs.capabilities.streamingRead !== false && context.fs.capabilities.read !== false)) &&
      Object.getPrototypeOf(backing)?.constructor?.name === "MemoryFileSystem" &&
      !Object.prototype.hasOwnProperty.call(backing, "readStream") &&
      !Object.prototype.hasOwnProperty.call(backing, "readFile")
    ) {
      try {
        assertCommandRequirements(context, grepRequirements, SINGLE_FILE_OPERAND, fastBacking?.capabilities);
        const maxFileBytes = Number.isFinite(limits.maxFileBytes) ? limits.maxFileBytes : undefined;
        const raw = tryReadMemoryFileViewSync(backing, path, maxFileBytes, context.signal, false, () => {
          if (fastBacking !== undefined) (context as unknown as { _chargeFastFsOp(): void })._chargeFastFsOp();
          else chargeRuntimeFileSystemOperation(context.fs);
        });
        if (raw !== undefined) context.inputBudget?.check(raw.byteLength);
        if (raw !== undefined && raw.length < 65536 && !hasNulOrNonAscii(raw, 0, raw.length)) {
          const literalStart = anchoredStart ? 1 : 0;
          const litLen = pat.length - literalStart;
          const firstByte = pat.charCodeAt(literalStart);
          const lineLimit = Math.min(internalBufferLimit, limits.maxLineBytes ?? Infinity);
          const outBuffer = new Uint8Array(64 * 1024);
          let outUsed = 0;
          let anySelected = false;
          let linesScanned = 0;
          let lineStart = 0;
          let exceededLines = false;
          while (lineStart < raw.length) {
            if ((linesScanned & 63) === 0) context.signal.throwIfAborted();
            if ((++linesScanned & 4095) === 0) {
              exceededLines = true;
              break;
            }
            let lineEnd = raw.indexOf(10, lineStart);
            if (lineEnd < 0) lineEnd = raw.length;
            const lineLen = lineEnd - lineStart;
            if (lineLen > lineLimit) {
              throw new FsError("EFBIG", { message: "line buffer limit exceeded" });
            }
            const maxPos = lineEnd - litLen;
            let matched = false;
            if (anchoredStart) {
              if (lineStart <= maxPos && raw[lineStart] === firstByte) {
                let equal = true;
                for (let offset = 1; equal && offset < litLen; offset++) {
                  equal = raw[lineStart + offset] === pat.charCodeAt(literalStart + offset);
                }
                matched = equal;
              }
            } else {
              let pos = lineStart;
              while (pos <= maxPos) {
                const index = raw.indexOf(firstByte, pos);
                if (index < 0 || index > maxPos) break;
                let equal = true;
                for (let offset = 1; equal && offset < litLen; offset++) {
                  equal = raw[index + offset] === pat.charCodeAt(literalStart + offset);
                }
                if (equal) { matched = true; break; }
                pos = index + 1;
              }
            }
            if (matched) {
              anySelected = true;
              for (let i = lineStart; i < lineEnd; i++) {
                outBuffer[outUsed++] = raw[i]!;
              }
              outBuffer[outUsed++] = 10;
            }
            lineStart = lineEnd + 1;
          }
          if (!exceededLines) {
            if (!outUsed) {
              return anySelected ? RESOLVED_EXIT_ZERO : RESOLVED_EXIT_ONE;
            }
            const pending = outputRange(context, outBuffer, outUsed);
            if (isSyncResolved(pending)) {
              return anySelected ? RESOLVED_EXIT_ZERO : RESOLVED_EXIT_ONE;
            }
            return pending.then(anySelected ? RETURN_EXIT_ZERO : RETURN_EXIT_ONE);
          }
        }
        if (raw !== undefined) return tryFastGrepAsciiAsync(context, limits, pat, fileArg, anchoredStart, raw);
      } catch (error) {
        context.signal.throwIfAborted();
        if (error instanceof RegexExecutionError) return Promise.reject(error);
        return diagnostic(context, error).then(RETURN_EXIT_TWO);
      }
    }
  }
  return tryFastGrepAsciiAsync(context, limits, pat, fileArg, anchoredStart);
}

async function tryFastGrepAsciiAsync(
  context: Parameters<CommandDefinition["execute"]>[0],
  limits: GrepLimits,
  pat: string,
  fileArg: string | undefined,
  anchoredStart: boolean,
  admittedBytes?: Uint8Array,
): Promise<{ exitCode: number }> {
  const literalStart = anchoredStart ? 1 : 0;
  const litLen = pat.length - literalStart;
  const firstByte = pat.charCodeAt(literalStart);
  const outBuffer = new Uint8Array(64 * 1024);
  let outUsed = 0;
  let anySelected = false;
  let subjectLedger: EreLedger | undefined;
  let linesScanned = 0;
  const flush = (): Promise<void> | undefined => {
    if (!outUsed) return;
    const bytes = outBuffer.slice(0, outUsed);
    outUsed = 0;
    const pending = output(context, bytes);
    return isSyncResolved(pending) ? undefined : pending;
  };
  try {
    if (fileArg !== undefined && fileArg !== "-") {
      const path = pathOf(context, fileArg);
      const backing = getRuntimeBackingFileSystem(context.fs) ?? context.fs;
      if (
        !context.fs.fuse && backing !== undefined &&
        backing.capabilitiesFor === undefined &&
        path !== "/dev" &&
        !path.startsWith("/dev/") &&
        context.fs.capabilities.streamingRead !== false &&
        context.fs.capabilities.read !== false &&
        Object.getPrototypeOf(backing)?.constructor?.name === "MemoryFileSystem" &&
        !Object.prototype.hasOwnProperty.call(backing, "readStream") &&
        !Object.prototype.hasOwnProperty.call(backing, "readFile")
      ) {
        assertCommandRequirements(context, grepRequirements, ["file"]);
        const maxFileBytes = Number.isFinite(limits.maxFileBytes) ? limits.maxFileBytes : undefined;
        const raw = admittedBytes ?? tryReadMemoryFileViewSync(backing, path, maxFileBytes, context.signal, false,
          () => chargeRuntimeFileSystemOperation(context.fs));
        if (admittedBytes === undefined && raw !== undefined) context.inputBudget?.check(raw.byteLength);
        if (raw !== undefined) {
          const lineLimit = Math.min(internalBufferLimit, limits.maxLineBytes ?? Infinity);
          let lineStart = 0;
          while (lineStart < raw.length) {
            context.signal.throwIfAborted();
            if ((++linesScanned & 4095) === 0) await yieldTurn(context.signal);
            let lineEnd = raw.indexOf(10, lineStart);
            if (lineEnd < 0) lineEnd = raw.length;
            const lineLen = lineEnd - lineStart;
            if (lineLen > lineLimit) {
              throw new FsError("EFBIG", { message: "line buffer limit exceeded" });
            }
            if (hasNulOrNonAscii(raw, lineStart, lineEnd)) {
              subjectLedger ??= new EreLedger({ maxExpansionBytes: Infinity, maxExpansionFields: Infinity });
              if (await isBinarySubject(raw.subarray(lineStart, lineEnd), subjectLedger, context.signal)) break;
            }
            const maxPos = lineEnd - litLen;
            let matched = false;
            if (anchoredStart) {
              if (lineStart <= maxPos && raw[lineStart] === firstByte) {
                let equal = true;
                for (let offset = 1; equal && offset < litLen; offset++) {
                  equal = raw[lineStart + offset] === pat.charCodeAt(literalStart + offset);
                }
                matched = equal;
              }
            } else {
              let pos = lineStart;
              while (pos <= maxPos) {
                const index = raw.indexOf(firstByte, pos);
                if (index < 0 || index > maxPos) break;
                let equal = true;
                for (let offset = 1; equal && offset < litLen; offset++) {
                  equal = raw[index + offset] === pat.charCodeAt(literalStart + offset);
                }
                if (equal) { matched = true; break; }
                pos = index + 1;
              }
            }
            if (matched) {
              anySelected = true;
              if (outUsed + lineLen + 1 > outBuffer.length) {
                const pending = flush();
                if (pending) await pending;
              }
              if (lineLen + 1 > outBuffer.length) {
                await output(context, new Uint8Array(raw.subarray(lineStart, lineEnd)));
                await output(context, NEWLINE_BYTES);
              } else {
                for (let i = lineStart; i < lineEnd; i++) {
                  outBuffer[outUsed++] = raw[i]!;
                }
                outBuffer[outUsed++] = 10;
              }
            }
            lineStart = lineEnd + 1;
          }
          const pending = flush();
          if (pending) await pending;
          return { exitCode: anySelected ? 0 : 1 };
        }
      }
    }
    const source = fileArg === undefined || fileArg === "-"
      ? input(context)
      : requiredFileInput(context, grepRequirements, "file", fileArg, limits.maxFileBytes ?? Infinity);
    await forEachGrepLineBatch(source, 10, limits.maxLineBytes ?? Infinity, () => 128, false, async (batch, endOfChunk) => {
      for (let b = 0; b < batch.length; b++) {
        context.signal.throwIfAborted();
        if ((++linesScanned & 4095) === 0) await yieldTurn(context.signal);
        const line = batch[b]!;
        const chunk = line.chunk ?? line.bytes;
        const lStart = line.chunk ? line.start! : 0;
        const lEnd = line.chunk ? line.searchEnd! : chunk.length;
        const lineLen = lEnd - lStart;
        if (hasNulOrNonAscii(chunk, lStart, lEnd)) {
          subjectLedger ??= new EreLedger({ maxExpansionBytes: Infinity, maxExpansionFields: Infinity });
          if (await isBinarySubject(chunk.subarray(lStart, lEnd), subjectLedger, context.signal)) return false;
        }
        const maxPos = lEnd - litLen;
        let matched = false;
        if (anchoredStart) {
          if (lStart <= maxPos && chunk[lStart] === firstByte) {
            let equal = true;
            for (let offset = 1; equal && offset < litLen; offset++) {
              equal = chunk[lStart + offset] === pat.charCodeAt(literalStart + offset);
            }
            matched = equal;
          }
        } else {
          let pos = lStart;
          while (pos <= maxPos) {
            const index = chunk.indexOf(firstByte, pos);
            if (index < 0 || index > maxPos) break;
            let equal = true;
            for (let offset = 1; equal && offset < litLen; offset++) {
              equal = chunk[index + offset] === pat.charCodeAt(literalStart + offset);
            }
            if (equal) { matched = true; break; }
            pos = index + 1;
          }
        }
        if (!matched) continue;
        anySelected = true;
        if (outUsed + lineLen + 1 > outBuffer.length) {
          const pending = flush();
          if (pending) await pending;
        }
        if (lineLen + 1 > outBuffer.length) {
          await output(context, new Uint8Array(chunk.subarray(lStart, lEnd)));
          await output(context, NEWLINE_BYTES);
        } else {
          for (let i = lStart; i < lEnd; i++) {
            outBuffer[outUsed++] = chunk[i]!;
          }
          outBuffer[outUsed++] = 10;
        }
      }
      if (endOfChunk || outUsed >= 8192) {
        const pending = flush();
        if (pending) await pending;
      }
      return true;
    });
    const pending = flush();
    if (pending) await pending;
    return { exitCode: anySelected ? 0 : 1 };
  } catch (error) {
    const pending = flush();
    if (pending) await pending;
    context.signal.throwIfAborted();
    if (error instanceof RegexExecutionError) throw error;
    await diagnostic(context, error);
    return { exitCode: 2 };
  }
}

async function executeGrepWithSession(
  context: Parameters<CommandDefinition["execute"]>[0],
  session: Parameters<Parameters<typeof withRegexSession>[2]>[0],
  limits: GrepLimits,
  maxPatternCount: number,
  bufferLimit: number,
  patternStdin?: ByteSource,
): Promise<{ exitCode: number }> {
    try {
      let afterContext = 0;
      let beforeContext = 0;
      let fileSelection: "l" | "L" | undefined;
      let filenameOption: "h" | "H" | undefined;
      let matcher: "G" | "E" | "F" | "P" | undefined;
      let helpRequested = false;
      let ignoreCase = false;
      const binaryFiles: { mode: "text" | "without-match" | "binary" } = { mode: "binary" };
      let directoriesAction: string | undefined;
      const filters: { key: string; pattern: string }[] = [];
      let rewrittenArgs: string[] | undefined;
      for (let i = 0; i < context.args.length; i++) {
        const arg = context.args[i]!;
        if (arg === "--") break;
        if (!arg.startsWith("-") || arg === "-") continue;
        if (arg.startsWith("--")) {
          if (arg.includes("=")) continue;
          if (arg === "--color" || arg === "--colour") {
            (rewrittenArgs ??= context.args.slice())[i] = `${arg}=auto`;
            continue;
          }
          const key = GREP_LONG_OPTIONS[arg.slice(2)];
          if (typeof key === "string" && (key.endsWith(":") || GREP_SHORT_OPTIONS.includes(`${key}:`))) i++;
          continue;
        }
        if (/^-[0-9]+$/u.test(arg)) {
          (rewrittenArgs ??= context.args.slice())[i] = `-C${arg.slice(1)}`;
          continue;
        }
        for (let offset = 1; offset < arg.length; offset++) {
          if (GREP_SHORT_OPTIONS.includes(`${arg[offset]}:`)) {
            if (offset === arg.length - 1) i++;
            break;
          }
        }
      }
      const normalizedArgs = rewrittenArgs ?? context.args;
      const parsed = parseOptions(normalizedArgs, GREP_SHORT_OPTIONS, GREP_LONG_OPTIONS, false, undefined, (key, index, offset) => {
        const text = normalizedArgs[index]!.slice(offset);
        if (["include", "exclude", "exclude-from"].includes(key)) filters.push({ key, pattern: text });
        if (key === "d") directoriesAction = text;
        if (key === "binary-files") {
          if (text !== "text" && text !== "without-match" && text !== "binary") throw new UsageError(`unsupported binary-files mode '${text}'; use text`);
          binaryFiles.mode = text;
        }
        if (!["A", "B", "C"].includes(key)) return;
        try {
          const length = integer(text);
          if (key === "A" || key === "C") afterContext = length;
          if (key === "B" || key === "C") beforeContext = length;
        }
        catch { throw new UsageError(`${text}: invalid context length argument`); }
      }, key => {
        if (key === "help") helpRequested = true;
        if (!helpRequested && (key === "G" || key === "E" || key === "F" || key === "P")) {
          if (matcher !== undefined && matcher !== key) throw new UsageError("conflicting matchers specified");
          matcher = key;
        }
        if (key === "l" || key === "L") fileSelection = key;
        if (key === "h" || key === "H") filenameOption = key;
        if (key === "i") ignoreCase = true;
        if (key === "no-ignore-case") ignoreCase = false;
        if (key === "I") binaryFiles.mode = "without-match";
        if (key === "a") binaryFiles.mode = "text";
        if (key === "r" || key === "R") directoriesAction = "recurse";
      });
      if (fileSelection) parsed.flags.delete(fileSelection === "l" ? "L" : "l");
      if (filenameOption) parsed.flags.delete(filenameOption === "h" ? "H" : "h");
      if (parsed.flags.has("V")) {
        await output(context, `${context.command} (safe-bash)\n`);
        return { exitCode: 0 };
      }
      if (parsed.flags.has("help")) {
        await output(context, `Usage: grep [OPTION]... PATTERN [FILE]...
Print lines matching PATTERN. With no FILE, or FILE -, read standard input.

  -G, --basic-regexp       Use basic regular expressions (default)
  -E, --extended-regexp    Use extended regular expressions
  -F, --fixed-strings      Use fixed strings
  -e, --regexp=PATTERN     Add a pattern (repeatable)
  -f, --file=FILE          Read patterns from FILE
  -i, --ignore-case        Ignore case distinctions
  -v, --invert-match       Select nonmatching lines
  -w, --word-regexp        Match whole words
  -x, --line-regexp        Match whole lines
  -n, --line-number        Print line numbers
  -H, --with-filename      Print filenames
  -h, --no-filename        Suppress filenames
  -o, --only-matching      Print only matching parts
  -c, --count              Print matching line counts
  -l, --files-with-matches Print filenames with matches
  -L, --files-without-match Print filenames without matches
  -q, --quiet, --silent    Suppress normal output
  -m, --max-count=NUM      Stop after NUM selected lines per file
  -A, --after-context=NUM  Print NUM lines after selected lines
  -B, --before-context=NUM Print NUM lines before selected lines
  -C, --context=NUM        Print NUM lines before and after selected lines
  -s, --no-messages        Suppress file error messages
  -a, --text               Process input as text
  -z, --null-data          Use NUL-delimited records
  -b, --byte-offset        Print byte offsets (match offsets with -o)
  -Z, --null               Follow printed filenames with NUL
  -r, --recursive          Search directories recursively
  -R, --dereference-recursive Follow links during recursive search
  -d, --directories=ACTION Read, skip or recurse into directories
  -D, --devices=ACTION     Read or skip special files
      --include=GLOB      Search matching basenames
      --exclude=GLOB      Skip matching basenames
      --exclude-dir=GLOB  Skip matching directories
      --exclude-from=FILE Read exclusion globs from FILE
      --no-group-separator Suppress separators between context groups
      --no-ignore-case    Use case-sensitive matching
      --line-buffered     Accepted; output writes are already awaited
      --color=WHEN, --colour=WHEN Accept never or auto for non-terminal output
      --binary-files=text Treat input as text within regex executor limits
      --binary            Preserve bytes (no Windows text-mode translation)
      --label=LABEL       Name standard input in filename prefixes
      --initial-tab       Insert a tab after line prefixes
      --group-separator=SEP Use SEP between context groups
      --help              Display this help and exit
  -V, --version           Display implementation information and exit
      --                  End options

Exit status: 0 when a line is selected, 1 when none is selected, 2 on error.
Regular expression support depends on the configured regex executor.
The default bounded matcher rejects BRE groups, intervals, backreferences and escape extensions.
Use extended alternation: grep -E 'Remove upvote|Upvoted'
For literal alternatives: grep -F -e 'Remove upvote' -e 'Upvoted'
If an action succeeded but filtering failed, retry only the read-only verification;
inspect the resulting state before repeating the action.
`);
        return { exitCode: 0 };
      }
      let positionalPattern: string | undefined;
      const color = value(parsed, "color");
      if (color !== undefined && color !== "never" && color !== "auto") throw new UsageError(`unsupported color mode '${color}'; use never or auto (non-terminal output)`);
      if (!parsed.flags.has("e") && !parsed.flags.has("f")) {
        if (!parsed.operands.length) throw new UsageError("missing pattern");
        positionalPattern = parsed.operands.shift()!;
      }
      const multipleFiles = parsed.operands.length > 1;
      const patternFiles = parsed.values.get("f") ?? [];
      const patterns: string[] = [];
      let patternCount = 0;
      let patternBytes = 0;
      const admit = (chunk: string | Uint8Array, atStart: boolean): boolean => {
        context.signal.throwIfAborted();
        const size = typeof chunk === "string" ? shellValueByteLength(chunk) : chunk.length;
        if (size > bufferLimit - patternBytes) throw new UsageError(`pattern byte limit exceeded (${bufferLimit} bytes)`);
        patternBytes += size;
        for (let offset = 0; offset < chunk.length;) {
          if (atStart && ++patternCount > maxPatternCount) throw new UsageError(`pattern count limit exceeded (${maxPatternCount})`);
          const newline = typeof chunk === "string" ? chunk.indexOf("\n", offset) : chunk.indexOf(10, offset);
          if (newline < 0) return false;
          offset = newline + 1;
          atStart = true;
        }
        return atStart;
      };
      const addArgument = (pattern: string) => {
        admit(pattern, true);
        if (pattern !== "") {
          let ascii = true;
          for (let i = 0; i < pattern.length; i++) {
            if (pattern.charCodeAt(i) >= 128) { ascii = false; break; }
          }
          const latin1 = ascii ? pattern : latin1Text(encoder.encode(pattern));
          let start = 0;
          while (start < latin1.length) {
            const newline = latin1.indexOf("\n", start);
            if (newline < 0) {
              patterns.push(start === 0 ? latin1 : latin1.slice(start));
              break;
            }
            patterns.push(latin1.slice(start, newline));
            start = newline + 1;
          }
        }
        if (pattern === "" || pattern.endsWith("\n")) {
          if (++patternCount > maxPatternCount) throw new UsageError(`pattern count limit exceeded (${maxPatternCount})`);
          patterns.push("");
        }
      };
      async function* admitted(source: ByteSource): ByteSource {
        let atStart = true;
        for await (const chunk of source) {
          atStart = admit(chunk, atStart);
          yield chunk;
        }
      }
      const ePatterns = parsed.values.get("e");
      if (ePatterns) for (const pattern of ePatterns) addArgument(pattern);
      // A compressed-input wrapper can keep -f - separate from search stdin.
      const patternInput = patternStdin === undefined ? undefined : (async function* () { yield* patternStdin; })();
      for (const name of patternFiles) {
        const source = name === "-" ? patternInput ?? input(context) : requiredFileInput(context, grepRequirements, "pattern-file", name, bufferLimit - patternBytes);
        for await (const line of lines(admitted(source))) patterns.push(latin1Text(line.bytes));
      }
      if (positionalPattern !== undefined) addArgument(positionalPattern);
      const maxCountArgument = value(parsed, "m");
      let maxCount = maxCountArgument === undefined || maxCountArgument === "-1" ? Infinity : integer(maxCountArgument);
      // GNU grep skips input for a sole inverted empty pattern, except with -L.
      if (patterns.length === 1 && patterns[0] === "" && parsed.flags.has("v") &&
          !parsed.flags.has("w") && !parsed.flags.has("x") &&
          (!parsed.flags.has("L") || parsed.flags.has("q"))) maxCount = 0;
      const needsMatcher = maxCount > 0 || parsed.flags.has("L") && !parsed.flags.has("q");
      let vmMatcher: ErgonomicVmMatcher | undefined;
      let effectivePatterns = patterns;
      let effectiveExtended = parsed.flags.has("E") || parsed.flags.has("P");
      if (needsMatcher && (limits.ergonomicRegex || parsed.flags.has("P")) && (!parsed.flags.has("F") || parsed.flags.has("a"))) {
        try {
          // The Unicode VM consumes scalars; delegated patterns remain byte strings.
          const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
          const prepared = prepareErgonomicRegex(ignoreCase ? patterns.map(pattern => decoder.decode(latin1Bytes(pattern))) : patterns, {
            kind: "grep",
            fixed: parsed.flags.has("F"),
            binaryText: parsed.flags.has("a"),
            extended: effectiveExtended,
            perl: parsed.flags.has("P"),
            caseMode: ignoreCase ? "insensitive" : "sensitive",
            forceVm: ignoreCase,
            whole: parsed.flags.has("x"),
            word: parsed.flags.has("w"),
            nullData: parsed.flags.has("z"),
          });
          if (prepared.mode === "vm") {
            vmMatcher = prepared.vm;
            effectivePatterns = [];
          } else {
            effectivePatterns = [...prepared.patterns];
            effectiveExtended = prepared.extended;
          }
        } catch (err) {
          if (err instanceof SearchError) throw new UsageError(err.message);
          throw err;
        }
      }
      const descriptor: GrepDescriptor = {
        kind: "grep", patterns: effectivePatterns, fixed: parsed.flags.has("F"), extended: effectiveExtended,
        insensitive: ignoreCase, whole: parsed.flags.has("x"), word: parsed.flags.has("w"),
      };
      if (needsMatcher) {
        const initRes = session.runSync(descriptor, EMPTY_GREP_ROWS);
        if (initRes instanceof Promise) await initRes;
      }
      const skipBinarySubjects = binaryFiles.mode === "without-match" || binaryFiles.mode === "binary" && !parsed.flags.has("F");
      let subjectLedger: EreLedger | undefined;
      const runGrepBatch = (batch: GrepLine[]) => {
        if (skipBinarySubjects && batch.some(line => hasNulOrNonAscii(line.bytes, 0, line.bytes.length))) return (async () => {
          subjectLedger ??= new EreLedger({ maxExpansionBytes: Infinity, maxExpansionFields: Infinity });
          for (const line of batch) {
            if (await isBinarySubject(line.bytes, subjectLedger, context.signal)) return undefined;
          }
          return vmMatcher ? vmMatcher.batchSync(batch) : session.runSync(descriptor, batch);
        })();
        return vmMatcher ? vmMatcher.batchSync(batch) : session.runSync(descriptor, batch);
      };
      const batchSize = Number.isFinite(maxCount) || parsed.flags.has("q") || parsed.flags.has("l") || parsed.flags.has("L") ? 1 : 128;
      const delimiter = parsed.flags.has("z") ? "\0" : "\n";
      const delimiterBytes = parsed.flags.has("z") ? NUL_BYTES : NEWLINE_BYTES;
      const lineBuffered = parsed.flags.has("line-buffered") || parsed.flags.has("o");
      let outBuffer: Uint8Array | undefined;
      let outStart = 0;
      let outUsed = 0;
      const flushOutSyncOrAsync = (): Promise<void> | undefined => {
        if (!outBuffer || outUsed === outStart) return undefined;
        const view = outBuffer.slice(outStart, outUsed);
        const p = output(context, view);
        if (isSyncResolved(p)) {
          outStart = 0;
          outUsed = 0;
          return undefined;
        }
        outStart = outUsed;
        return p.then(() => {
          if (outStart === outUsed) {
            outStart = 0;
            outUsed = 0;
          }
        });
      };
      const flushOut = async () => {
        const p = flushOutSyncOrAsync();
        if (p) await p;
      };
      const writeOut = async (chunk: string | Uint8Array) => {
        const bytes = typeof chunk === "string" ? (chunk.length === 0 ? undefined : encoder.encode(chunk)) : (chunk.length === 0 ? undefined : chunk);
        if (!bytes) return;
        if (lineBuffered || parsed.flags.has("o") || bytes.length > 16 * 1024) {
          await flushOut();
          await output(context, bytes);
          return;
        }
        outBuffer ??= new Uint8Array(64 * 1024);
        if (outUsed + bytes.length > outBuffer.length) {
          await flushOut();
          outBuffer = new Uint8Array(64 * 1024);
          outStart = 0;
          outUsed = 0;
        }
        outBuffer.set(bytes, outUsed);
        outUsed += bytes.length;
      };
      const extractMatches = parsed.flags.has("o") && !["c", "q", "l", "L", "v"].some(flag => parsed.flags.has(flag));
      const displayLines = !["c", "q", "l", "L"].some(flag => parsed.flags.has(flag));
      const withContext = (beforeContext > 0 || afterContext > 0) && displayLines && !(parsed.flags.has("o") && parsed.flags.has("v"));
      const before = withContext ? beforeContext : 0;
      const after = withContext ? afterContext : 0;
      let emittedGroup = false;
      let anySelected = false;
      let failed = false;
      const targets = (parsed.operands.length === 0 && directoriesAction === undefined && !parsed.flags.has("r") && !parsed.flags.has("R") && !parsed.values.has("d") && !parsed.values.has("D") && filters.length === 0)
        ? SINGLE_STDIN_FILE
        : grepFiles(context, parsed, filters, () => { failed = true; }, directoriesAction);
      for await (const { name, nested } of targets) {
        let count = 0;
        let number = 0;
        let byteOffset = 0;
        let nextOffset = 0;
        let lastCovered = 0;
        let remainingAfter = 0;
        let pendingBytes = 0;
        const pending = withContext ? new Map<number, Line & { offset: number }>() : undefined;
        const named = name === "-" ? value(parsed, "label") ?? "(standard input)" : name;
        const hasLinePrefix = (!parsed.flags.has("h") && (parsed.flags.has("H") || multipleFiles || nested)) || parsed.flags.has("n") || parsed.flags.has("b");
        const delimiterByte = delimiterBytes[0]!;
        const prefix = (lineNumber = false, position = number, separator = ":", offset = byteOffset) => `${!parsed.flags.has("h") && (parsed.flags.has("H") || multipleFiles || nested) ? `${named}${parsed.flags.has("Z") ? "\0" : separator}` : ""}${lineNumber && parsed.flags.has("n") ? `${position}${separator}` : ""}${lineNumber && parsed.flags.has("b") ? `${offset}${separator}` : ""}${lineNumber && parsed.flags.has("T") && (parsed.flags.has("n") || parsed.flags.has("b") || !parsed.flags.has("h") && (parsed.flags.has("H") || multipleFiles || nested)) ? "\t" : ""}`;
        const emitContext = async (line: Line, position: number, offset = byteOffset) => {
          if (!parsed.flags.has("o")) {
            await writeOut(prefix(true, position, "-", offset));
            await writeOut(line.bytes);
            await writeOut(delimiterBytes);
          }
          lastCovered = position;
        };
        try {
          const source = name === "-" ? input(context) : requiredFileInput(context, grepRequirements, "file", name, limits.maxFileBytes ?? Infinity);
          let earlyExitZero = false;
          const invertMatch = parsed.flags.has("v");
          const isQuiet = parsed.flags.has("q");
          const isListFiles = parsed.flags.has("l") || parsed.flags.has("L");
          const isCountOnly = parsed.flags.has("c");
          const isOnlyMatching = parsed.flags.has("o");
          const canFastBufferLines = !isQuiet && !isListFiles && !isCountOnly && !withContext && !isOnlyMatching && !hasLinePrefix && !lineBuffered && binaryFiles.mode !== "without-match";
          const processBatchSlow = async (batch: GrepLine[], endOfChunk: boolean, resultsPromise?: Promise<readonly (readonly { start: number; end: number }[])[] | undefined>, startIdx = 0, precomputedResults?: readonly (readonly { start: number; end: number }[])[]): Promise<boolean> => {
            const results = precomputedResults ?? await resultsPromise!;
            if (results === undefined) return false;
            for (let index = startIdx; index < batch.length; index++) {
              const line = batch[index]!;
              context.signal.throwIfAborted();
              number++;
              byteOffset = nextOffset;
              const curLineLen = line.searchEnd !== undefined ? line.searchEnd - line.start! : line.bytes.length;
              nextOffset += curLineLen + (line.terminated ? 1 : 0);
              const found = results[index]!;
              const selected = count < maxCount && (found.length > 0) !== invertMatch;
              if (!selected) {
                if (remainingAfter > 0) {
                  await emitContext(line, number);
                  remainingAfter--;
                  if (count >= maxCount && remainingAfter === 0) return false;
                } else if (before > 0) {
                  if (pending!.size >= before) {
                    const oldest = pending!.keys().next().value!;
                    pendingBytes -= pending!.get(oldest)!.bytes.length + 1;
                    pending!.delete(oldest);
                  }
                  const size = line.bytes.length + 1;
                  if (size > (limits.maxContextBytes ?? Infinity) - pendingBytes) throw new UsageError(`context byte limit exceeded (${limits.maxContextBytes} bytes)`);
                  pending!.set(number, { bytes: Uint8Array.from(line.bytes), terminated: line.terminated, offset: byteOffset });
                  pendingBytes += size;
                }
                continue;
              }
              count++;
              anySelected = true;
              if (isQuiet) { earlyExitZero = true; return false; }
              if (isListFiles) return false;
              if (!isCountOnly) {
                if (withContext) {
                  const first = pending!.keys().next().value ?? number;
                  if (!parsed.flags.has("no-group-separator") && emittedGroup && (lastCovered === 0 || first > lastCovered + 1)) await writeOut((value(parsed, "group-separator") ?? "--") + delimiter);
                  for (const [position, previous] of pending!) await emitContext(previous, position, previous.offset);
                  pending!.clear();
                  pendingBytes = 0;
                  remainingAfter = after;
                  lastCovered = number;
                  emittedGroup = true;
                }
                if (isOnlyMatching) {
                  if (!invertMatch) {
                    let end = -1;
                    for (const match of found) {
                      if (match.start === match.end || match.start < end) continue;
                      await writeOut(prefix(true, number, ":", byteOffset + match.start));
                      await writeOut(line.bytes.subarray(match.start, match.end));
                      await writeOut(delimiterBytes);
                      end = match.end;
                    }
                  }
                } else {
                  if (!hasLinePrefix && !lineBuffered && line.chunk !== undefined && line.start !== undefined && line.searchEnd !== undefined) {
                    const lStart = line.start;
                    const lEnd = line.searchEnd;
                    const lLen = lEnd - lStart;
                    outBuffer ??= new Uint8Array(64 * 1024);
                    if (outUsed + lLen + 1 <= outBuffer.length) {
                      const c = line.chunk;
                      let dst = outUsed;
                      for (let i = lStart; i < lEnd; i++) outBuffer[dst++] = c[i]!;
                      outBuffer[dst++] = delimiterByte;
                      outUsed = dst;
                      if (count >= maxCount && remainingAfter === 0) return false;
                      continue;
                    }
                  }
                  const p = hasLinePrefix ? prefix(true) : "";
                  if (p) await writeOut(p);
                  await writeOut(line.bytes);
                  await writeOut(delimiterBytes);
                }
              }
              if (count >= maxCount && remainingAfter === 0) return false;
            }
            if (endOfChunk || lineBuffered || outUsed - outStart >= 8192) await flushOut();
            return true;
          };
          if (maxCount > 0) await forEachGrepLineBatch(source, parsed.flags.has("z") ? 0 : 10, limits.maxLineBytes ?? Infinity, () => batchSize, extractMatches, (batch, endOfChunk) => {
            const resOrPromise = runGrepBatch(batch);
            if (resOrPromise instanceof Promise || !canFastBufferLines) {
              return resOrPromise instanceof Promise
                ? processBatchSlow(batch, endOfChunk, resOrPromise)
                : processBatchSlow(batch, endOfChunk, undefined, 0, resOrPromise);
            }
            const results = resOrPromise;
            for (let index = 0; index < batch.length; index++) {
              const line = batch[index]!;
              context.signal.throwIfAborted();
              number++;
              byteOffset = nextOffset;
              const curLineLen = line.searchEnd !== undefined ? line.searchEnd - line.start! : line.bytes.length;
              nextOffset += curLineLen + (line.terminated ? 1 : 0);
              const found = results[index]!;
              const selected = count < maxCount && (found.length > 0) !== invertMatch;
              if (!selected) continue;
              if (line.chunk !== undefined && line.start !== undefined && line.searchEnd !== undefined) {
                const lStart = line.start;
                const lEnd = line.searchEnd;
                const lLen = lEnd - lStart;
                outBuffer ??= new Uint8Array(64 * 1024);
                if (outUsed + lLen + 1 <= outBuffer.length) {
                  count++;
                  anySelected = true;
                  const c = line.chunk;
                  let dst = outUsed;
                  for (let i = lStart; i < lEnd; i++) outBuffer[dst++] = c[i]!;
                  outBuffer[dst++] = delimiterByte;
                  outUsed = dst;
                  if (count >= maxCount) return false;
                  continue;
                }
              }
              number--;
              nextOffset = byteOffset;
              return processBatchSlow(batch, endOfChunk, undefined, index, results);
            }
            if ((endOfChunk || outUsed - outStart >= 8192) && outUsed > outStart) {
              const p = flushOutSyncOrAsync();
              return p ? p.then(() => true) : true;
            }
            return true;
          });
          if (earlyExitZero) return { exitCode: 0 };
          const finalFlush = flushOutSyncOrAsync();
          if (finalFlush) await finalFlush;
          if (parsed.flags.has("q")) continue;
          if (parsed.flags.has("l") && count > 0 || parsed.flags.has("L") && count === 0) {
            await output(context, named + (parsed.flags.has("Z") ? "\0" : "\n"));
          } else if (maxCount > 0 && parsed.flags.has("c") && !parsed.flags.has("l") && !parsed.flags.has("L")) await output(context, prefix() + count + delimiter);
        } catch (error) {
          await flushOut();
          context.signal.throwIfAborted();
          if (error instanceof RegexExecutionError) throw error;
          failed = true;
          if (!parsed.flags.has("s")) await diagnostic(context, error);
        }
      }
      return { exitCode: failed ? 2 : anySelected ? 0 : 1 };

    } catch (error) {
      context.signal.throwIfAborted();
      await diagnostic(context, error);
      return { exitCode: 2 };
    }
}

export function createGrepCommands(executor: RegexExecutor, limits: GrepLimits = {}, patternStdin?: ByteSource): CommandDefinition[] {
  for (const [key, value] of Object.entries(limits)) {
    if (key === "ergonomicRegex") continue;
    if (value !== undefined && value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) throw new RangeError("grep limits must be positive safe integers");
  }
  const maxPatternCount = limits.maxPatterns ?? Infinity;
  const bufferLimit = limits.maxPatternBytes ?? Infinity;
  const canFastAscii = inProcessRegexProviders.has(executor.provider);
  const defs: CommandDefinition[] = [{
    name: "grep",
    filesystemRequirements: grepRequirements,
    execute: context => {
      const args = context.args;
      if (
        canFastAscii &&
        !(executor as unknown as { disposed?: boolean }).disposed &&
        (args.length === 1 || args.length === 2) &&
        !hasYieldCheckpoint(context.signal) &&
        maxPatternCount >= 1
      ) {
        const pat = args[0]!;
        const fileArg = args[1];
        if (
          pat.length >= 1 &&
          pat.length <= 64 &&
          pat.length <= bufferLimit &&
          pat.charCodeAt(0) !== 45 &&
          (fileArg === undefined || fileArg === "-" || fileArg.charCodeAt(0) !== 45)
        ) {
          const anchoredStart = pat.length >= 2 && pat.charCodeAt(0) === 94;
          const literalStart = anchoredStart ? 1 : 0;
          let simpleAscii = true;
          for (let i = literalStart; i < pat.length; i++) {
            if (!isSimpleAsciiLiteralChar(pat.charCodeAt(i))) {
              simpleAscii = false;
              break;
            }
          }
          if (simpleAscii) {
            return tryFastGrepAscii(context, limits, pat, fileArg, anchoredStart);
          }
        }
      }
      return executeGrepSlow(context, executor, limits, maxPatternCount, bufferLimit, patternStdin);
    },
  }];
  builtInDirectContextExecutors.add(defs[0]!.execute);
  return defs;
}

function executeGrepSlow(
  context: Parameters<CommandDefinition["execute"]>[0],
  executor: RegexExecutor,
  limits: GrepLimits,
  maxPatternCount: number,
  bufferLimit: number,
  patternStdin?: ByteSource,
): Promise<{ exitCode: number }> {
  return withRegexSession(context, executor, session =>
    executeGrepWithSession(context, session, limits, maxPatternCount, bufferLimit, patternStdin),
  );
}
