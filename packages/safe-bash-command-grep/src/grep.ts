import { latin1Bytes, latin1Text } from "safe-bash-io-engine/byte-encoding";
import { concatShellValues, shellValueBytes, shellValueText, type ShellValue, shellValueByteLength } from "safe-bash-contracts/value";
import { PublicDiagnostic } from "safe-bash-contracts/public-diagnostic";
import { hasYieldCheckpoint, yieldTurn } from "safe-bash-contracts/yield";
import { EreLedger } from "safe-bash-regex-engine/ere/limits";
import { validateUtf8 } from "safe-bash-regex-engine/utf8";
import { FsError, getCommandArguments, type ByteSource, type CommandDefinition } from "safe-bash-contracts";
import { builtInDirectContextExecutors, bufferLimit as internalBufferLimit, concatenate, diagnostic, encoder, input, integer, lines, options as parseOptions, output, UsageError, value, type Line } from "safe-bash-io-engine/internal";
import { RecordBuffer } from "safe-bash-io-engine/record-buffer";
import { RegexExecutor, RegexExecutionError, withRegexSession } from "safe-bash-regex-engine/execution/portable";
import { boundedRegexProviderLimits } from "safe-bash-regex-engine/execution/bounded-provider";
import { unlimitedRegexProviders, trustedInputRows, type GrepDescriptor } from "safe-bash-regex-engine/execution/protocol";
import { prepareErgonomicRegex, type ErgonomicRegexConfig, type ErgonomicVmMatcher } from "safe-bash-search-engine/ergonomic-regex";
import { SearchError } from "safe-bash-search-engine/options";
import { grepRequirements, requiredFileInput } from "safe-bash-io-engine/commands/search/requirements";
import { grepFiles, grepPath, indexedGrepFiles, type GrepFile } from "./grep-files.js";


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
const EMPTY_GREP_BYTES = new Uint8Array(0);
trustedInputRows.add(EMPTY_GREP_ROWS);
const syncResolved = Symbol.for("safe-bash.syncResolved");
function isSyncResolved(promise: unknown): boolean {
  return Boolean(promise && typeof promise === "object" && (promise as Record<symbol, unknown>)[syncResolved]);
}
const READ_WINDOW = 2;
const NEWLINE_BYTES = new Uint8Array([10]);
const NUL_BYTES = new Uint8Array([0]);
const SINGLE_STDIN_FILE: readonly { name: string; nested: boolean; size?: bigint }[] = Object.freeze([Object.freeze({ name: "-", nested: false })]);
export const GREP_SHORT_OPTIONS = "GEFPivnclLqhHowxae:f:m:szA:B:C:bZrRd:D:ITUV";
export const GREP_LONG_OPTIONS: Readonly<Record<string, string | false>> = Object.freeze({
  color: "color:", colour: "color:", "binary-files": "binary-files:", binary: "U",
  label: "label:", "initial-tab": "T", "group-separator": "group-separator:", help: false, version: "V",
  "basic-regexp": "G", "extended-regexp": "E", "fixed-strings": "F", "perl-regexp": "P", "ignore-case": "i",
  "invert-match": "v", "line-number": "n", count: "c", "files-with-matches": "l",
  "files-without-match": "L", quiet: "q", silent: "q", "no-filename": "h", "with-filename": "H",
  "only-matching": "o", "word-regexp": "w", "line-regexp": "x", regexp: "e", file: "f",
  "max-count": "m", "no-messages": "s", text: "a", "null-data": "z", "after-context": "A",
  "before-context": "B", context: "C", "byte-offset": "b", null: "Z", recursive: "r",
  "dereference-recursive": "R", directories: "d", devices: "D", "line-buffered": false,
  "no-group-separator": false, "no-ignore-case": false, include: "include:", exclude: "exclude:",
  "exclude-from": "exclude-from:", "exclude-dir": "exclude-dir:", indexed: false,
});

// Preserve argument positions so compressed wrappers can select original operands.
export function normalizeGrepArguments(args: readonly string[], stopAtOperand = false): readonly string[] {
  let rewrittenArgs: string[] | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") break;
    if (!arg.startsWith("-") || arg === "-") {
      if (stopAtOperand) break;
      continue;
    }
    if (arg.startsWith("--")) {
      if (arg.includes("=")) continue;
      let name = arg.slice(2);
      if (!Object.hasOwn(GREP_LONG_OPTIONS, name)) {
        const matches = Object.keys(GREP_LONG_OPTIONS).filter(option => option.startsWith(name));
        if (matches.length !== 1) continue;
        name = matches[0]!;
      }
      if (name === "color" || name === "colour") {
        (rewrittenArgs ??= args.slice())[i] = `${arg}=auto`;
        continue;
      }
      const key = GREP_LONG_OPTIONS[name];
      if (typeof key === "string" && (key.endsWith(":") || GREP_SHORT_OPTIONS.includes(`${key}:`))) i++;
      continue;
    }
    if (/^-[0-9]+$/u.test(arg)) {
      (rewrittenArgs ??= args.slice())[i] = `-C${arg.slice(1)}`;
      continue;
    }
    for (let offset = 1; offset < arg.length; offset++) {
      if (GREP_SHORT_OPTIONS.includes(`${arg[offset]}:`)) {
        if (offset === arg.length - 1) i++;
        break;
      }
    }
  }
  return rewrittenArgs ?? args;
}

async function forEachGrepLineBatch(
  source: ByteSource,
  separator: number,
  splitNul: boolean,
  maxLineBytes: number,
  maxRecords: () => number,
  all: boolean,
  onChunk: (chunk: Uint8Array) => boolean,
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
      if (!onChunk(chunk)) return;
      let start = 0;
      let pooledLines = 0;
      let nul = splitNul ? chunk.indexOf(0) : -1;
      let lineEnd = chunk.indexOf(separator);
      let next = lineEnd;
      if (nul >= 0 && (next < 0 || nul < next)) next = nul;
      while (start < chunk.length) {
        const end = next;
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
        if (nul === end) nul = chunk.indexOf(0, start);
        if (lineEnd === end) lineEnd = chunk.indexOf(separator, start);
        next = lineEnd;
        if (nul >= 0 && (next < 0 || nul < next)) next = nul;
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
          pooledLines = Math.max(pooledLines, poolCount);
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
      for (let index = 0; index < pooledLines; index++) grepLinePool[index]!.reset(EMPTY_GREP_BYTES, 0, 0, false, false);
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
  fileArg: ShellValue | undefined,
  anchoredStart: boolean,
): Promise<{ exitCode: number }> {
  return tryFastGrepAsciiAsync(context, limits, pat, fileArg, anchoredStart);
}

async function tryFastGrepAsciiAsync(
  context: Parameters<CommandDefinition["execute"]>[0],
  limits: GrepLimits,
  pat: string,
  fileArg: ShellValue | undefined,
  anchoredStart: boolean,
): Promise<{ exitCode: number }> {
  const locale = context.env.LC_ALL || context.env.LC_CTYPE || context.env.LANG || "C.UTF-8";
  const unicode = locale !== "C" && locale !== "POSIX";
  const literalStart = anchoredStart ? 1 : 0;
  const litLen = pat.length - literalStart;
  const firstByte = pat.charCodeAt(literalStart);
  const outBuffer = new Uint8Array(64 * 1024);
  let outUsed = 0;
  let anySelected = false;
  let subjectLedger: EreLedger | undefined;
  let binary = false;
  let linesScanned = 0;
  const flush = (): Promise<void> | undefined => {
    if (!outUsed) return;
    const bytes = outBuffer.slice(0, outUsed);
    outUsed = 0;
    const pending = output(context, bytes);
    return isSyncResolved(pending) ? undefined : pending;
  };
  try {
    const source = fileArg === undefined || fileArg === "-"
      ? input(context)
      : requiredFileInput(context, grepRequirements, "file", grepPath(context, fileArg), limits.maxFileBytes ?? Infinity);
    await forEachGrepLineBatch(source, 10, false, limits.maxLineBytes ?? Infinity, () => 128, false, chunk => {
      binary ||= chunk.includes(0);
      return true;
    }, async (batch, endOfChunk) => {
      for (let b = 0; b < batch.length; b++) {
        context.signal.throwIfAborted();
        if ((++linesScanned & 4095) === 0) await yieldTurn(context.signal);
        const line = batch[b]!;
        const chunk = line.chunk ?? line.bytes;
        const lStart = line.chunk ? line.start! : 0;
        const lEnd = line.chunk ? line.searchEnd! : chunk.length;
        const lineLen = lEnd - lStart;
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
            // Bound absent-candidate scans to this line, not the remaining chunk.
            const candidate = line.bytes.indexOf(firstByte, pos - lStart);
            if (candidate < 0) break;
            const index = lStart + candidate;
            if (index > maxPos) break;
            let equal = true;
            for (let offset = 1; equal && offset < litLen; offset++) {
              equal = chunk[index + offset] === pat.charCodeAt(literalStart + offset);
            }
            if (equal) { matched = true; break; }
            pos = index + 1;
          }
        }
        if (!matched) continue;
        if (unicode && !binary && hasNulOrNonAscii(line.bytes, 0, line.bytes.length)) {
          subjectLedger ??= new EreLedger({ maxExpansionBytes: Infinity, maxExpansionFields: Infinity });
          binary = await isBinarySubject(line.bytes, subjectLedger, context.signal);
        }
        anySelected = true;
        if (binary) {
          const named = fileArg === undefined || fileArg === "-" ? "(standard input)" : fileArg;
          await context.stderr.write(shellValueBytes(concatShellValues([`${context.command}: `, named, ": binary file matches\n"])));
          return false;
        }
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
    await diagnostic(context, error, fileArg === undefined ? undefined : shellValueText(fileArg));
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
      const stopAtOperand = context.env.POSIXLY_CORRECT !== undefined;
      const carrier = getCommandArguments(context);
      const operands: ShellValue[] = [];
      const normalizedArgs = normalizeGrepArguments(context.args, stopAtOperand);
      const parsed = parseOptions(normalizedArgs, GREP_SHORT_OPTIONS, GREP_LONG_OPTIONS, stopAtOperand, index => operands.push(carrier.values[index]!), (key, index, offset) => {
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
      --indexed           Query up to 100 provider candidates in one directory
                          Requires one literal; no traversal fallback
                          Incomplete index results print a warning and exit 2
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
      --color=WHEN, --colour=WHEN Highlight matches with always; auto stays plain for non-terminal output
      --binary-files=text Treat input as text within regex executor limits
  -U, --binary            Preserve bytes (no Windows text-mode translation)
      --label=LABEL       Name standard input in filename prefixes
  -T, --initial-tab       Align numeric fields and tab after line prefixes
      --group-separator=SEP Use SEP between context groups
      --help              Display this help and exit
  -V, --version           Display implementation information and exit
      --                  End options

Exit status: 0 when a line is selected, 1 when none is selected, 2 on error.
Regular expression support depends on the configured regex executor.
The bounded matcher supports BRE/ERE groups, backreferences and bracket elements.
GNU BRE word, whitespace and boundary escapes are supported.
Use extended alternation: grep -E 'Remove upvote|Upvoted'
For literal alternatives: grep -F -e 'Remove upvote' -e 'Upvoted'
If an action succeeded but filtering failed, retry only the read-only verification;
inspect the resulting state before repeating the action.
`);
        return { exitCode: 0 };
      }
      let positionalPattern: string | undefined;
      const color = value(parsed, "color");
      if (color !== undefined && color !== "never" && color !== "auto" && color !== "always") throw new UsageError(`unsupported color mode '${color}'; use never, auto or always`);
      const colorize = color === "always";
      const colors = { ms: "01;31", mc: "01;31", sl: "", cx: "", fn: "35", ln: "32", bn: "32", se: "36" };
      let erase = "\x1b[K", reverse = false;
      if (colorize) for (const capability of (context.env.GREP_COLORS ?? "").split(":")) {
        const equals = capability.indexOf("=");
        const key = equals < 0 ? capability : capability.slice(0, equals);
        const code = equals < 0 ? undefined : capability.slice(equals + 1);
        // GNU stops at malformed SGR values, retaining earlier capabilities.
        if (code !== undefined && [...code].some(char => char !== ";" && (char < "0" || char > "9"))) break;
        if (key === "ne") erase = "";
        else if (key === "rv") reverse = true;
        else if (code !== undefined) {
          if (key === "mt") colors.ms = colors.mc = code;
          else if (Object.hasOwn(colors, key)) colors[key as keyof typeof colors] = code;
        }
      }
      const sgr = (code: string) => `\x1b[${code}m${erase}`;
      const reset = sgr("");
      const paint = (text: string, code: string) => colorize && code && text ? sgr(code) + text + reset : text;
      if (!parsed.flags.has("e") && !parsed.flags.has("f")) {
        if (!parsed.operands.length) throw new UsageError("missing pattern");
        positionalPattern = parsed.operands.shift()!;
        operands.shift();
      }
      const indexedText = positionalPattern ?? parsed.values.get("e")?.[0];
      if (parsed.flags.has("indexed") && (
        !indexedText || indexedText.includes("\n") || indexedText.includes("\0") ||
        (parsed.values.get("e")?.length ?? 1) !== 1 || parsed.flags.has("f") ||
        !parsed.flags.has("F") && [...indexedText].some(character => ".^$[](){}*+?|\\".includes(character)) ||
        parsed.operands.length !== 1 || parsed.operands[0] === "-" ||
        ["v", "L", "c", "R", "P", "z", "include", "exclude", "exclude-from", "exclude-dir", "d", "D"].some(flag => parsed.flags.has(flag))
      )) throw new UsageError("--indexed requires one nonempty literal and one directory; pattern files, inversion, symlink following and file filters are unsupported");
      if (parsed.flags.has("indexed")) context = Object.create(context, { fs: { value: Object.create(context.fs, {
        // Keep the normal input/cleanup/budget path, but never expand a symlink
        // if a candidate or its ancestor changes between validation and open.
        readlink: { value() { throw new FsError("ELOOP", { message: "indexed search does not follow symlinks" }); } },
      }) } });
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
      const indexed = parsed.flags.has("indexed") ? await indexedGrepFiles(context, operands[0]!, indexedText!, !ignoreCase) : undefined;
      if (indexed && !indexed.complete) await diagnostic(context, new UsageError("indexed search is incomplete; missing matches do not prove absence"));
      const maxCountArgument = value(parsed, "m");
      let maxCount = maxCountArgument === undefined || maxCountArgument === "-1" ? Infinity : integer(maxCountArgument);
      // No patterns select no records; -v and -L still need to examine input.
      if (patterns.length === 0 && !parsed.flags.has("v") &&
          (!parsed.flags.has("L") || parsed.flags.has("q"))) return { exitCode: 1 };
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
          const config: ErgonomicRegexConfig = {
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
          };
          let prepared = prepareErgonomicRegex(ignoreCase ? patterns.map(pattern => decoder.decode(latin1Bytes(pattern))) : patterns, config);
          if (prepared.mode === "vm" && !ignoreCase) {
            let decodedPatterns: string[] | undefined;
            try {
              decodedPatterns = patterns.map(pattern => decoder.decode(latin1Bytes(pattern)));
            } catch (err) {
              // Keep the VM's existing byte-pattern admission for non-UTF-8 files.
              if (!(err instanceof TypeError)) throw err;
            }
            if (decodedPatterns) prepared = prepareErgonomicRegex(decodedPatterns, config);
          }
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
      const vmLimits = boundedRegexProviderLimits.get(session.executor.provider);
      if (vmMatcher && !vmLimits) throw new UsageError("regex provider does not support VM budget accounting");
      if (vmMatcher) await vmMatcher.batch(EMPTY_GREP_ROWS, patterns, vmLimits!, context.signal);
      const locale = context.env.LC_ALL || context.env.LC_CTYPE || context.env.LANG || "C.UTF-8";
      const descriptor: GrepDescriptor = {
        unicode: locale !== "C" && locale !== "POSIX",
        kind: "grep", patterns: effectivePatterns, fixed: parsed.flags.has("F"), extended: effectiveExtended,
        insensitive: ignoreCase, whole: parsed.flags.has("x"), word: parsed.flags.has("w"),
      };
      // ASCII patterns and subjects have identical byte and UTF-8 semantics.
      // Keep finite-budget and third-party providers on their original descriptor.
      const asciiDescriptor = !vmMatcher && descriptor.unicode &&
        unlimitedRegexProviders.has(session.executor.provider) && effectivePatterns.every(pattern => {
          for (let i = 0; i < pattern.length; i++) if (pattern.charCodeAt(i) >= 128) return false;
          return true;
        }) ? { ...descriptor, unicode: false } : undefined;
      if (needsMatcher) {
        const initRes = session.runSync(descriptor, EMPTY_GREP_ROWS);
        if (initRes instanceof Promise) await initRes;
      }
      let subjectLedger: EreLedger | undefined;
      const batchSize = Number.isFinite(maxCount) || parsed.flags.has("q") || parsed.flags.has("l") || parsed.flags.has("L") ? 1 : 128;
      const delimiterBytes = parsed.flags.has("z") ? NUL_BYTES : NEWLINE_BYTES;
      const lineBuffered = parsed.flags.has("line-buffered") || parsed.flags.has("o");
      const controller = new AbortController();
      const writeOutput = (bytes: string | Uint8Array): Promise<void> => {
        try {
          const result = output(context, bytes);
          return isSyncResolved(result) ? result : result.catch(error => {
            controller.abort(error);
            throw error;
          });
        } catch (error) {
          controller.abort(error);
          throw error;
        }
      };
      let outBuffer: Uint8Array | undefined;
      let outStart = 0;
      let outUsed = 0;
      const flushOutSyncOrAsync = (): Promise<void> | undefined => {
        if (!outBuffer || outUsed === outStart) return undefined;
        const view = outBuffer.slice(outStart, outUsed);
        const p = writeOutput(view);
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
          await writeOutput(bytes);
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
      const displayLines = !["c", "q", "l", "L"].some(flag => parsed.flags.has(flag));
      const withContext = ["A", "B", "C"].some(key => parsed.values.has(key)) && displayLines;
      const before = withContext ? beforeContext : 0;
      const after = withContext ? afterContext : 0;
      const extractMatches = displayLines && (colorize || parsed.flags.has("o") && (!parsed.flags.has("v") || before > 0 || after > 0));
      let emittedGroup = false;
      let anySelected = false;
      let failed = false;
      const processTarget = async ({ name, nested, size }: GrepFile, prefetched?: ByteSource) => {
        const previouslySelected = anySelected;
        let count = 0;
        let number = 0;
        let byteOffset = 0;
        let nextOffset = 0;
        let selectedEnd = 0;
        let lastCovered = 0;
        let remainingAfter = 0;
        let pendingBytes = 0;
        const pending = withContext ? new Map<number, number | Line & { offset: number; matches?: readonly { start: number; end: number }[] }>() : undefined;
        const named = shellValueText(name) === "-" ? value(parsed, "label") ?? "(standard input)" : name;
        const showFilename = !parsed.flags.has("h") && (parsed.flags.has("H") || multipleFiles || nested);
        const hasLinePrefix = showFilename || parsed.flags.has("n") || parsed.flags.has("b");
        const numberWidth = parsed.flags.has("T") ? size === undefined ? 19 : String(size + 1n).length : 0;
        const delimiterByte = delimiterBytes[0]!;
        const paintedName = shellValueBytes(colorize && colors.fn && shellValueByteLength(named) ? concatShellValues([sgr(colors.fn), named, reset]) : named);
        const prefix = (lineNumber = false, position = number, separator = ":", offset = byteOffset) => {
          const sep = paint(separator, colors.se);
          return concatenate([...(showFilename ? [paintedName, encoder.encode(parsed.flags.has("Z") ? "\0" : sep)] : []), encoder.encode(`${lineNumber && parsed.flags.has("n") ? paint(String(position).padStart(numberWidth), colors.ln) + sep : ""}${lineNumber && parsed.flags.has("b") ? paint(String(offset).padStart(numberWidth), colors.bn) + sep : ""}${lineNumber && parsed.flags.has("T") && hasLinePrefix ? "\t" : ""}`)]);
        };
        const writeLine = async (bytes: Uint8Array, matches: readonly { start: number; end: number }[] = [], selected = true) => {
          const lineColor = colorize ? colors[selected !== (reverse && parsed.flags.has("v")) ? "sl" : "cx"] : "";
          const matchColor = colorize ? colors[selected ? "ms" : "mc"] : "";
          let end = 0;
          if (lineColor && bytes.length) await writeOut(sgr(lineColor));
          if (matchColor) for (const match of matches) {
            if (match.start === match.end || match.start < end) continue;
            await writeOut(bytes.subarray(end, match.start));
            await writeOut(sgr(matchColor));
            await writeOut(bytes.subarray(match.start, match.end));
            await writeOut(reset);
            end = match.end;
            if (lineColor && end < bytes.length) await writeOut(sgr(lineColor));
          }
          await writeOut(bytes.subarray(end));
          if (lineColor && end < bytes.length) await writeOut(reset);
          await writeOut(delimiterBytes);
        };
        const writeMatches = async (line: Line, matches: readonly { start: number; end: number }[], position: number, offset: number, selected: boolean) => {
          const matchColor = colors[selected ? "ms" : "mc"];
          let end = -1;
          for (const match of matches) {
            if (match.start === match.end || match.start < end) continue;
            const bytes = line.bytes.subarray(match.start, match.end);
            // Only the extracted bytes reach stdout under -o.
            if (descriptor.unicode && binaryFiles.mode !== "text" && hasNulOrNonAscii(bytes, 0, bytes.length)) {
              subjectLedger ??= new EreLedger({ maxExpansionBytes: Infinity, maxExpansionFields: Infinity });
              if (await isBinarySubject(bytes, subjectLedger, context.signal)) {
                if (binaryFiles.mode === "binary") await context.stderr.write(shellValueBytes(concatShellValues([`${context.command}: `, named, ": binary file matches\n"])));
                return false;
              }
            }
            await writeOut(prefix(true, position, selected ? ":" : "-", offset + match.start));
            if (colorize && matchColor) await writeOut(sgr(matchColor));
            await writeOut(bytes);
            if (colorize && matchColor) await writeOut(reset);
            await writeOut(delimiterBytes);
            end = match.end;
          }
          return true;
        };
        const emitContext = async (line: Line, position: number, offset = byteOffset, matches: readonly { start: number; end: number }[] = []) => {
          if (parsed.flags.has("o")) {
            if (parsed.flags.has("v") && !await writeMatches(line, matches, position, offset, false)) return false;
          } else {
            if (descriptor.unicode && binaryFiles.mode !== "text" && hasNulOrNonAscii(line.bytes, 0, line.bytes.length)) {
              subjectLedger ??= new EreLedger({ maxExpansionBytes: Infinity, maxExpansionFields: Infinity });
              if (await isBinarySubject(line.bytes, subjectLedger, context.signal)) {
                if (binaryFiles.mode === "binary") await context.stderr.write(shellValueBytes(concatShellValues([`${context.command}: `, named, ": binary file matches\n"])));
                return false;
              }
            }
            await writeOut(prefix(true, position, "-", offset));
            await writeLine(line.bytes, matches, false);
          }
          lastCovered = position;
          return true;
        };
        try {
          const stdinInput = name === "-" && maxCount > 0 && Number.isFinite(maxCount) && context.stdinInput?.stat?.type === "file"
            ? context.stdinInput : undefined;
          const initialPosition = stdinInput?.position ?? 0;
          const source = prefetched ?? (name === "-" ? input(context) : requiredFileInput(context, grepRequirements, "file", grepPath(context, name), limits.maxFileBytes ?? Infinity));
          let earlyExitZero = false;
          let binary = false;
          let binaryFrom = Infinity;
          const runGrepBatch = (batch: GrepLine[]) => {
            binaryFrom = Infinity;
            const needsSubjectCheck = (asciiDescriptor !== undefined || descriptor.unicode && binaryFiles.mode !== "text" && !binary) &&
              batch.some(line => hasNulOrNonAscii(line.bytes, 0, line.bytes.length));
            if (asciiDescriptor && !needsSubjectCheck) return session.runSync(asciiDescriptor, batch);
            if (descriptor.unicode && binaryFiles.mode !== "text" && !binary && needsSubjectCheck && displayLines && !isOnlyMatching) return (async () => {
              const results = await (vmMatcher ? vmMatcher.batch(batch, patterns, vmLimits!, context.signal) : session.runSync(descriptor, batch));
              subjectLedger ??= new EreLedger({ maxExpansionBytes: Infinity, maxExpansionFields: Infinity });
              for (let index = 0; index < batch.length; index++) {
                // Unlike NUL input, invalid UTF-8 matters only on selected output.
                if ((results[index]!.length > 0) !== invertMatch && await isBinarySubject(batch[index]!.bytes, subjectLedger, context.signal)) {
                  binaryFrom = index;
                  break;
                }
              }
              return results;
            })();
            return vmMatcher ? vmMatcher.batch(batch, patterns, vmLimits!, context.signal) : session.runSync(descriptor, batch);
          };
          const invertMatch = parsed.flags.has("v");
          const isQuiet = parsed.flags.has("q");
          const isListFiles = parsed.flags.has("l") || parsed.flags.has("L");
          const isCountOnly = parsed.flags.has("c");
          const isOnlyMatching = parsed.flags.has("o");
          const canFastBufferLines = !colorize && !isQuiet && !isListFiles && !isCountOnly && !withContext && !isOnlyMatching && !hasLinePrefix && !lineBuffered && binaryFiles.mode !== "without-match";
          const processBatchSlow = async (batch: GrepLine[], endOfChunk: boolean, resultsPromise?: Promise<readonly (readonly { start: number; end: number }[])[]>, startIdx = 0, precomputedResults?: readonly (readonly { start: number; end: number }[])[]): Promise<boolean> => {
            const results = precomputedResults ?? await resultsPromise!;
            for (let index = startIdx; index < batch.length; index++) {
              if (index === binaryFrom) {
                binary = true;
                if (binaryFiles.mode === "without-match") return false;
              }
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
                  if (!await emitContext(line, number, byteOffset, found)) return false;
                  remainingAfter--;
                  if (count >= maxCount && remainingAfter === 0) return false;
                } else if (!binary && before > 0) {
                  if (pending!.size >= before) {
                    const oldest = pending!.keys().next().value!;
                    const previous = pending!.get(oldest)!;
                    pendingBytes -= typeof previous === "number" ? previous : previous.bytes.length + 1;
                    pending!.delete(oldest);
                  }
                  const size = line.bytes.length + 1;
                  if (size > (limits.maxContextBytes ?? Infinity) - pendingBytes) throw new UsageError(`context byte limit exceeded (${limits.maxContextBytes} bytes)`);
                  // Noninverted -o needs only positions and byte charges for grouping and admission.
                  pending!.set(number, isOnlyMatching && !invertMatch ? size : { bytes: Uint8Array.from(line.bytes), terminated: line.terminated, offset: byteOffset, ...(extractMatches ? { matches: found } : {}) });
                  pendingBytes += size;
                }
                continue;
              }
              count++;
              selectedEnd = nextOffset;
              anySelected = true;
              if (isQuiet) { earlyExitZero = true; return false; }
              if (isListFiles) return false;
              if (!isCountOnly) {
                if (binary) {
                  await context.stderr.write(shellValueBytes(concatShellValues([`${context.command}: `, named, ": binary file matches\n"])));
                  return false;
                }
                if (withContext) {
                  const first = pending!.keys().next().value ?? number;
                  if (!parsed.flags.has("no-group-separator") && emittedGroup && (lastCovered === 0 || first > lastCovered + 1)) {
                    const separator = value(parsed, "group-separator") ?? "--";
                    await writeOut((colorize && colors.se ? sgr(colors.se) + separator + reset : separator) + "\n");
                  }
                  for (const [position, previous] of pending!) {
                    if (typeof previous !== "number" && !await emitContext(previous, position, previous.offset, previous.matches)) return false;
                  }
                  pending!.clear();
                  pendingBytes = 0;
                  remainingAfter = after;
                  lastCovered = number;
                  emittedGroup = true;
                }
                if (isOnlyMatching) {
                  if (!invertMatch) {
                    if (!await writeMatches(line, found, number, byteOffset, true)) return false;
                  }
                } else {
                  if (!colorize && !hasLinePrefix && !lineBuffered && line.chunk !== undefined && line.start !== undefined && line.searchEnd !== undefined) {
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
                  await writeLine(line.bytes, found);
                }
              }
              if (count >= maxCount && remainingAfter === 0) return false;
            }
            if (endOfChunk || lineBuffered || outUsed - outStart >= 8192) await flushOut();
            return true;
          };
          if (maxCount > 0) await forEachGrepLineBatch(source, delimiterByte, binaryFiles.mode === "binary" && delimiterByte !== 0, limits.maxLineBytes ?? Infinity, () => batchSize, extractMatches, chunk => {
            // Detect NULs in the input buffer before matcher batching or early matches.
            if (binaryFiles.mode !== "text" && delimiterByte !== 0) binary ||= chunk.includes(0);
            if (binary && binaryFiles.mode === "without-match") {
              // Discard only this file's matches; output already streamed stays written.
              count = 0;
              anySelected = previouslySelected;
              return false;
            }
            return true;
          }, (batch, endOfChunk) => {
            const resOrPromise = runGrepBatch(batch);
            if (resOrPromise instanceof Promise || !canFastBufferLines || binary) {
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
                  selectedEnd = nextOffset;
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
          // Trailing context and chunk read-ahead must remain available to the next reader.
          if (count >= maxCount) await stdinInput?.seek?.(initialPosition + selectedEnd, context.signal);
          if (earlyExitZero) return { exitCode: indexed && (!indexed.complete || failed) ? 2 : 0 };
          const finalFlush = flushOutSyncOrAsync();
          if (finalFlush) await finalFlush;
          if (parsed.flags.has("q")) return;
          if (parsed.flags.has("l") && count > 0 || parsed.flags.has("L") && count === 0) {
            await writeOutput(concatenate([paintedName, parsed.flags.has("Z") ? NUL_BYTES : NEWLINE_BYTES]));
          } else if (maxCount > 0 && parsed.flags.has("c") && !parsed.flags.has("l") && !parsed.flags.has("L")) await writeOutput(concatenate([prefix(), encoder.encode(count + "\n")]));
        } catch (error) {
          if (controller.signal.aborted) throw error;
          await flushOut();
          context.signal.throwIfAborted();
          if (error instanceof RegexExecutionError) throw error;
          failed = true;
          if (indexed || !parsed.flags.has("s")) await diagnostic(context, error, shellValueText(name));
        }
      };
      const readContext: typeof context = Object.create(context, { signal: { value: AbortSignal.any([context.signal, controller.signal]) } });
      const pending: {
        target: GrepFile;
        iterator: AsyncIterator<Uint8Array>;
        first: Promise<{ step: IteratorResult<Uint8Array> } | { error: unknown }>;
        cleanup: () => Promise<void>;
      }[] = [];
      const drainOne = async () => {
        const current = pending.shift()!;
        const source: ByteSource = (async function* () {
          const first = await current.first;
          if ("error" in first) throw first.error;
          let step = first.step;
          while (!step.done) {
            yield step.value;
            step = await current.iterator.next();
          }
        })();
        try { await processTarget(current.target, source); }
        catch (error) { controller.abort(error); throw error; }
        finally {
          try { await current.iterator.return?.(); }
          finally { await current.cleanup(); }
        }
      };
      const drain = async () => { while (pending.length) await drainOne(); };
      const targets = indexed?.targets ?? ((parsed.operands.length === 0 && directoriesAction === undefined && !parsed.flags.has("r") && !parsed.flags.has("R") && !parsed.values.has("d") && !parsed.values.has("D") && filters.length === 0)
        ? SINGLE_STDIN_FILE
        : grepFiles(readContext, { ...parsed, operands }, filters, async () => { await drain(); failed = true; }, directoriesAction));
      try {
        for await (const target of targets) {
          if (target.nested && target.size !== undefined && !parsed.flags.has("q") && maxCount > 0) {
            const cleanups: (() => void | Promise<void>)[] = [];
            const cleanup = async () => {
              let failure: { error: unknown } | undefined;
              while (cleanups.length) {
                try { await cleanups.pop()!(); }
                catch (error) { failure ??= { error }; }
              }
              if (failure) throw failure.error;
            };
            const sourceContext: typeof context = Object.create(readContext, {
              // Both published and current input helpers support command cleanup.
              registerScopeCleanup: { value: undefined },
              registerCleanup: { value(close: () => void | Promise<void>) { cleanups.push(close); } },
            });
            const iterator = requiredFileInput(sourceContext, grepRequirements, "file", grepPath(context, target.name), limits.maxFileBytes ?? Infinity)[Symbol.asyncIterator]();
            // Settle failures now, report them only when this target reaches its turn.
            const first = iterator.next().then(step => ({ step }), error => ({ error }));
            pending.push({ target, iterator, first, cleanup });
            if (pending.length >= READ_WINDOW) await drainOne();
          } else {
            await drain();
            const result = await processTarget(target);
            if (result) return result;
          }
        }
        await drain();
      } finally {
        // Pending next() calls must be interrupted before iterator cleanup can finish.
        controller.abort();
        await Promise.allSettled(pending.map(async current => {
          await current.first;
          try { await current.iterator.return?.(); }
          finally { await current.cleanup(); }
        }));
      }
      return { exitCode: failed || indexed && !indexed.complete ? 2 : anySelected ? 0 : 1 };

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
  const canFastAscii = unlimitedRegexProviders.has(executor.provider);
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
            return tryFastGrepAscii(context, limits, pat, fileArg === "-" ? "-" : getCommandArguments(context).values[1], anchoredStart);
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
