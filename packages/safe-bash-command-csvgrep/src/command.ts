import { openFuseFile, readFuseFileStream } from "safe-bash-contracts/filesystem";
import {
  commandRuntimeIdentity,
  getCommandArguments,
  type CommandContext,
  type CommandDefinition
} from "safe-bash-contracts/command";
import { shellValueByteLength } from "safe-bash-contracts/value";
import { FsError } from "safe-bash-contracts/errors";
import { readBytes, writeBytes, type ByteSource } from "safe-bash-contracts/io";
import { createOutputOperation, type OutputOperation } from "safe-bash-contracts/output";
import type { VirtualShellPlugin } from "safe-bash-contracts/plugin";
import {
  CsvBudget,
  CsvError,
  CsvParser,
  generatedHeaders,
  formatCsvCell,
  quoteCsvDiagnostic,
  selectColumns,
  serializeRow,
  type CsvDialect,
  type CsvLimits,
  type CsvRow
} from "safe-bash-csv-engine";
import { decimalDigit, parsePythonInteger } from "./integer.js";
import { openCsvInput } from "./compressed-input.js";
import { createMatcher, matchesRow, pythonRstrip, type MatchOptions } from "./match.js";
const usage = "usage: csvgrep [-h] [-d DELIMITER] [-t] [-q QUOTECHAR] [-u {0,1,2,3,4,5}] [-b]\n" +
  "               [-p ESCAPECHAR] [-z FIELD_SIZE_LIMIT] [-e ENCODING] [-S] [-H]\n" +
  "               [-K SKIP_LINES] [-v] [-l] [--add-bom] [--zero] [-V] [-n]\n" +
  "               [-c COLUMNS] [-m PATTERN] [-r REGEX] [-f MATCHFILE] [-i] [-a]\n" +
  "               [FILE]\n";
// Linux Python errno spellings, independent of the host's filesystem messages.
const fileErrors: Readonly<Partial<Record<FsError["code"], string>>> = {
  ENOENT: "[Errno 2] No such file or directory",
  EACCES: "[Errno 13] Permission denied",
  EPERM: "[Errno 1] Operation not permitted",
  EISDIR: "[Errno 21] Is a directory",
  ENOTDIR: "[Errno 20] Not a directory"
};
class CsvgrepArgumentError extends CsvError {
  constructor(message: string) { super("ARGUMENT", message); }
}
const bytePrototype = Object.getPrototypeOf(Uint8Array.prototype);
const byteExtent = Object.getOwnPropertyDescriptor(bytePrototype, "byteLength")!.get!;
const sharedEncoder = new TextEncoder();
const byteBuffer = Object.getOwnPropertyDescriptor(bytePrototype, "buffer")!.get!;
const byteOffset = Object.getOwnPropertyDescriptor(bytePrototype, "byteOffset")!.get!;
export interface CsvgrepOptions extends MatchOptions {
  help?: boolean;
  version?: boolean;
  verbose?: boolean;
  addBom?: boolean;
  columns?: string;
  any?: boolean;
  invert?: boolean;
  zero?: boolean;
  headerless?: boolean;
  lineNumbers?: boolean;
  names?: boolean;
  dialect?: CsvDialect;
  filePath?: string;
}
export interface CsvgrepCommandOptions {
  limits?: Partial<CsvLimits>;
  replace?: boolean;
}
export interface CsvgrepResult {
  readonly exitCode: number;
  readonly accounting: Readonly<CsvBudget["accounting"]>;
}
export function parseCsvgrepArguments(args: readonly string[], b: CsvBudget): CsvgrepOptions {
  const parsing = parseArguments(args, b);
  let next = parsing.next();
  while (!next.done) next = parsing.next();
  return next.value;
}

// Suspend at each FileType operand so execution can acquire it before parsing on.
function* parseArguments(args: readonly string[], b: CsvBudget): Generator<string, CsvgrepOptions> {
  const options: CsvgrepOptions = {},
    dialect: CsvDialect = {};
  let operand = false,
    ended = false;
  const boolean: Record<string, keyof CsvgrepOptions> = {
    "-h": "help",
    "--help": "help",
    "-v": "verbose",
    "--verbose": "verbose",
    "-V": "version",
    "--version": "version",
    "--add-bom": "addBom",
    "-a": "any",
    "--any-match": "any",
    "-i": "invert",
    "--invert-match": "invert",
    "--zero": "zero",
    "-H": "headerless",
    "--no-header-row": "headerless",
    "-l": "lineNumbers",
    "--linenumbers": "lineNumbers",
    "-n": "names",
    "--names": "names"
  };
  const string: Record<string, keyof CsvgrepOptions> = {
    "-c": "columns",
    "--columns": "columns",
    "-r": "regex",
    "--regex": "regex",
    "-m": "match",
    "--match": "match",
    "-f": "file",
    "--file": "file"
  };
  let extra: string | undefined;
  const dialectBoolean = ["--tabs", "--no-doublequote", "--skipinitialspace"];
  const dialectString = [
    "-d", "--delimiter", "-q", "--quotechar", "-p", "--escapechar",
    "-e", "--encoding", "-K", "--skip-lines", "-u", "--quoting", "-z", "--maxfieldsize"
  ];
  // Dialect candidates precede command candidates in csvkit's declarations.
  const longOptions = [...dialectBoolean, ...dialectString, ...Object.keys(boolean), ...Object.keys(string)]
    .filter(option => option.startsWith("--"));
  let shortOffset = 1;
  for (let i = 0; i < args.length; i++) {
    b.charge("work", 1);
    const raw = args[i]!;
    const equals: number = !ended && raw.startsWith("--") ? raw.indexOf("=") : -1;
    const short: boolean = !ended && raw.startsWith("-") && !raw.startsWith("--") && raw.length > 1;
    let arg = short ? `-${raw[shortOffset]}` : equals < 0 ? raw : raw.slice(0, equals);
    if (!ended && arg.startsWith("--") && arg !== "--" && !longOptions.includes(arg)) {
      const matches: string[] = [];
      for (const option of longOptions) {
        b.charge("work", Math.min(option.length, arg.length));
        if (!option.startsWith(arg)) continue;
        matches.push(option);
      }
      if (matches.length > 1)
        throw new CsvError("ARGUMENT", `ambiguous option: ${raw} could match ${matches.join(", ")}`);
      if (matches.length === 1) arg = matches[0]!;
    }
    const groupedBoolean = short &&
      (Object.hasOwn(boolean, arg) || ["-t", "-b", "-S"].includes(arg));
    const valueStart = shortOffset + 1;
    // Walk grouped flags without copying the remaining token for each flag.
    if (groupedBoolean && valueStart < raw.length) {
      shortOffset++;
      i--;
    } else shortOffset = 1;
    const attached = short && !groupedBoolean && valueStart < raw.length;
    if (attached) {
      b.charge("work", raw.length - valueStart);
      b.charge("retainedBytes", (raw.length - valueStart) * 2);
    }
    const inline = attached ? raw.slice(valueStart) : equals < 0 ? undefined : raw.slice(equals + 1);
    const isBoolean = Object.hasOwn(boolean, arg),
      isString = Object.hasOwn(string, arg);
    if (
      inline !== undefined &&
      (isBoolean || dialectBoolean.includes(arg))
    )
      throw new CsvError("ARGUMENT", `${arg} does not accept a value`);
    if (arg === "--" && !ended) {
      ended = true;
      continue;
    }
    if (!ended && isBoolean) {
      Object.assign(options, { [boolean[arg]!]: true });
      if (options.help || options.version) return options;
      continue;
    }
    if (
      !ended &&
      (isString ||
        dialectString.includes(arg))
    ) {
      const value = inline ?? args[++i];
      const negativeNumber =
        value !== undefined &&
        value.length > 1 &&
        value[0] === "-" &&
        (decimalDigit(value.codePointAt(1)!, b) >= 0 ||
          (value[1] === "." && value.length > 2 && value.charCodeAt(2) >= 48 && value.charCodeAt(2) <= 57));
      if (value === undefined || (inline === undefined && value.startsWith("-") && value !== "-" && !negativeNumber))
        throw new CsvError("ARGUMENT", `Expected a value for ${arg}`);
      if (isString) {
        if (string[arg] === "file") yield value;
        Object.assign(options, { [string[arg]!]: value });
      } else if (arg === "-d" || arg === "--delimiter") dialect.delimiter = value;
      else if (arg === "-q" || arg === "--quotechar") dialect.quote = value;
      else if (arg === "-p" || arg === "--escapechar") dialect.escape = value;
      else if (arg === "-e" || arg === "--encoding") {
        dialect.encoding = value;
      } else if (arg === "-K" || arg === "--skip-lines") {
        dialect.skipLines = Math.max(0, parsePythonInteger(value, b, "Invalid skip-lines value"));
      } else if (arg === "-u" || arg === "--quoting") {
        const quoting = parsePythonInteger(value, b, "Invalid quoting value");
        if (quoting < 0 || quoting > 5)
          throw new CsvError("ARGUMENT", "Invalid quoting value");
        dialect.quoting = quoting as NonNullable<CsvDialect["quoting"]>;
      } else {
        dialect.fieldCharacters = parsePythonInteger(value, b, "Invalid field size");
      }
      continue;
    }
    if (!ended && (arg === "-t" || arg === "--tabs")) {
      dialect.tabs = true;
      continue;
    }
    if (!ended && (arg === "-b" || arg === "--no-doublequote")) {
      dialect.doubleQuote = false;
      continue;
    }
    if (!ended && (arg === "-S" || arg === "--skipinitialspace")) {
      dialect.skipInitialSpace = true;
      continue;
    }
    // argparse reports unrecognized arguments after executing actions such as help.
    if (!ended && arg.startsWith("-") && arg !== "-") {
      extra ??= `Unsupported option ${arg}`;
      continue;
    }
    if (operand) {
      extra ??= "Only one CSV operand is accepted";
      continue;
    }
    options.filePath = arg;
    operand = true;
  }
  if (extra !== undefined) throw new CsvError("ARGUMENT", extra);
  options.dialect = dialect;
  return options;
}
export async function csvgrep(
  context: CommandContext,
  invocation?: CsvgrepOptions,
  configuration: CsvgrepCommandOptions = {}
): Promise<CsvgrepResult> {
  const controller = new AbortController(),
    signal = controller.signal;
  const limits = Object.freeze({ ...configuration.limits });
  let accepting = true,
    closing: Promise<void> | undefined;
  let stdout: OutputOperation | undefined, stderr: OutputOperation | undefined;
  const abort = (): void => controller.abort(context.signal.reason);
  const cleanup = (): Promise<void> => {
    if (closing) return closing;
    accepting = false;
    controller.abort(new Error("csvgrep invocation closed"));
    closing = Promise.resolve().then(async () => {
      if (task) await task.catch(() => {});
      const results = await Promise.allSettled([stdout?.close(), stderr?.close()]);
      context.signal.removeEventListener("abort", abort);
      const failures = results.filter((r) => r.status === "rejected").map((r) => r.reason);
      if (failures.length) throw new AggregateError(failures, "csvgrep cleanup failed");
    });
    return closing;
  };
  context.registerCleanup?.(cleanup);
  // Snapshot SDK primitives synchronously, before the first asynchronous boundary.
  const supplied =
    invocation &&
    Object.freeze({ ...invocation, dialect: Object.freeze({ ...invocation.dialect }) });
  const task = Promise.resolve().then(async () => {
    context.signal.throwIfAborted();
    if (!accepting) throw new Error("csvgrep invocation closed");
    context.signal.addEventListener("abort", abort, { once: true });
    if (context.signal.aborted) abort();
    const b = new CsvBudget(limits, signal);
    stdout = createOutputOperation({ signal }, context.stdout);
    stderr = createOutputOperation({ signal }, context.stderr);
    let outBatch: Uint8Array | undefined;
    let outBatchUsed = 0;
    let stdoutWrites = 0;
    const flushStdout = async (): Promise<void> => {
      if (outBatchUsed > 0) {
        const slice = outBatch!.subarray(0, outBatchUsed);
        // Transfer this buffer to the sink; it may retain the view after writing.
        outBatch = undefined;
        outBatchUsed = 0;
        stdoutWrites++;
        await writeBytes(stdout!.output, slice, signal);
      }
    };
    const write = async (text: string, diagnostic = false): Promise<void> => {
      signal.throwIfAborted();
      // Diagnostics are best effort within the same invocation quotas. Never
      // replace an admitted failure status with another reservation failure.
      if (diagnostic && (
        text.length > b.remaining("work") ||
        text.length * 3 > b.remaining("retainedBytes") ||
        text.length > b.remaining("outputBytes")
      )) return;
      b.charge("work", text.length);
      b.charge("retainedBytes", text.length * 3);
      // UTF-16 length is a lower bound for UTF-8; reserve the exact output before writing.
      if (text.length > b.remaining("outputBytes"))
        throw new CsvError("LIMIT", "outputBytes limit exceeded");
      const bytes = sharedEncoder.encode(text);
      if (diagnostic && bytes.length > b.remaining("outputBytes")) return;
      b.charge("outputBytes", bytes.length);
      if (diagnostic) {
        await flushStdout();
        await writeBytes(stderr!.output, bytes, signal);
      } else if (stdoutWrites < 2 || bytes.byteLength >= 8192) {
        await flushStdout();
        stdoutWrites++;
        await writeBytes(stdout!.output, bytes, signal);
      } else {
        if (outBatch && outBatchUsed + bytes.byteLength > outBatch.byteLength) await flushStdout();
        if (!outBatch) {
          b.charge("retainedBytes", 16384);
          outBatch = new Uint8Array(16384);
        }
        outBatch.set(bytes, outBatchUsed);
        outBatchUsed += bytes.byteLength;
      }
    };
    let stdin = context.stdin;
    let closeStdin: (() => Promise<IteratorResult<Uint8Array>>) | undefined;
    const source = (path: string): ByteSource => {
      signal.throwIfAborted();
      if (path.includes("\0")) throw new CsvError("ARGUMENT", "NUL is unavailable in VFS paths");
      if (path === "-") return stdin;
      const resolved = path.startsWith("/") ? path : `${context.cwd}/${path}`;
      return readFuseFileStream(context.fs, resolved, { signal, chunkSize: Math.max(1, Math.min(65536, b.limits.inputBytes - b.accounting.inputBytes, b.limits.retainedBytes - b.accounting.retainedBytes)) });
    };
    // Own the underlying iterator's idempotent return; readBytes cancellation also requests it.
    const consume = async (
      input: ByteSource,
      receive: (bytes: Uint8Array) => Promise<void>,
      stop: () => boolean = () => false
    ): Promise<void> => {
      const producer = input[Symbol.asyncIterator]();
      let returned: Promise<IteratorResult<Uint8Array>> | undefined;
      const close = (): Promise<IteratorResult<Uint8Array>> =>
        (returned ??= Promise.resolve().then(() =>
          producer.return ? producer.return() : { done: true, value: undefined }
        ));
      const reader = readBytes(
        { [Symbol.asyncIterator]: () => ({ next: () => producer.next(), return: close }) },
        signal
      )[Symbol.asyncIterator]();
      let complete = false,
        stopped = false;
      let failure: { error: unknown } | undefined;
      try {
        for (;;) {
          b.charge("work", 1);
          await b.checkpoint();
          const next = await reader.next();
          signal.throwIfAborted();
          if (next.done) {
            complete = true;
            break;
          }
          // Consume before advancing producer; decoding creates invocation-owned strings.
          const length = byteExtent.call(next.value) as number;
          const buffer = byteBuffer.call(next.value) as ArrayBuffer;
          const origin = byteOffset.call(next.value) as number;
          context.inputBudget?.check(b.getUsage("inputBytes") + length);
          if (length > b.remaining("inputBytes"))
            throw new CsvError("LIMIT", "inputBytes limit exceeded");
          for (let offset = 0; offset < length; offset += 4096) {
            await receive(new Uint8Array(buffer, origin + offset, Math.min(4096, length - offset)));
            await b.checkpoint();
            if (stop()) {
              stopped = true;
              break;
            }
          }
          if (stopped) break;
        }
      } catch (error) {
        failure = { error };
      }
      {
        if (!complete) {
          const results = await Promise.allSettled([reader.return?.(undefined), close()]);
          const errors = results
            .filter((result) => result.status === "rejected")
            .map((result) => result.reason);
          if (errors.length) {
            if (failure)
              throw new AggregateError(
                [failure.error, ...errors],
                "csvgrep input and cleanup failed"
              );
            if (errors.length === 1) throw errors[0];
            throw new AggregateError(errors, "csvgrep input cleanup failed");
          }
        }
      }
      if (failure) throw failure.error;
    };
    let matchFile: Awaited<ReturnType<typeof openFuseFile>> | undefined;
    const acquireMatchFile = async (path: string): Promise<void> => {
      await matchFile?.release();
      matchFile = undefined;
      signal.throwIfAborted();
      if (path === "-") return;
      b.charge("work", 1);
      b.charge("retainedBytes", 128);
      try {
        if (path.includes("\0")) throw new CsvError("ARGUMENT", "NUL is unavailable in VFS paths");
        matchFile = await openFuseFile(context.fs, path === "" || path.startsWith("/") ? path : `${context.cwd}/${path}`, { flag: "r", signal });
        if (matchFile.attr.type === "directory") throw new FsError("EISDIR");
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof FsError) {
          const operand = quoteCsvDiagnostic(path, b);
          throw new CsvgrepArgumentError(`argument -f/--file: can't open ${operand}: ${fileErrors[error.code] ?? error.code}: ${operand}`);
        }
        throw error;
      }
    };
    const matchSource = async function* (): AsyncGenerator<Uint8Array> {
      const file = matchFile!;
      let position = 0n;
      for (;;) {
        signal.throwIfAborted();
        const size = Math.max(1, Math.min(65536, b.remaining("inputBytes"), b.remaining("retainedBytes")));
        const bytes = await context.fs.read(file.ino, file.fh, position, size, { signal });
        signal.throwIfAborted();
        const length = byteExtent.call(bytes) as number;
        if (length > size) throw new FsError("EIO");
        if (!length) return;
        position += BigInt(length);
        yield bytes;
      }
    };
    try {
      let options: CsvgrepOptions;
      if (supplied) {
        for (const value of [...Object.values(supplied), ...Object.values(supplied.dialect ?? {})])
          if (typeof value === "string") {
            b.charge("argumentBytes", value.length);
            b.text(value);
            b.charge("work", value.length);
            b.charge("retainedBytes", value.length * 3);
            b.charge("argumentBytes", new TextEncoder().encode(value).length - value.length);
          }
        options = supplied;
        if (options.file !== undefined) await acquireMatchFile(options.file);
      } else {
        // Bound text before obtaining the canonical carrier, which may allocate for direct hosts.
        for (const value of context.args) {
          b.charge("argumentBytes", value.length + 1);
          b.text(value);
          b.charge("work", value.length + 1);
        }
        b.charge("retainedBytes", context.args.length * 128 + b.accounting.argumentBytes * 3);
        const carrier = getCommandArguments(context);
        for (let i = 0; i < carrier.values.length; i++) {
          const length = shellValueByteLength(carrier.values[i]!);
          b.charge("argumentBytes", Math.max(0, length - context.args[i]!.length));
          b.charge("retainedBytes", length * 3);
          b.charge("work", length);
          const bytes = carrier.bytes(i)!;
          try {
            new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
          } catch {
            throw new CsvError("ARGUMENT", "Arguments must be valid UTF-8");
          }
        }
        const parsing = parseArguments(context.args, b);
        let next = parsing.next();
        while (!next.done) {
          await acquireMatchFile(next.value);
          next = parsing.next();
        }
        options = next.value;
      }
      if (options.help || options.version) {
        await write(options.version ? "csvgrep 2.2.0\n" : "usage: csvgrep [options] [file]\n  -c, --columns COLUMNS    Columns to search\n  -m, --match TEXT         Match text\n  -r, --regex PATTERN      Match a regular expression\n  -f, --file FILE          Read matching values from a file\n  -i, --invert-match       Select nonmatching rows\n  -a, --any-match          Match any selected column\n  -n, --names              List column names\n  -d, --delimiter CHAR     Input delimiter\n  -t, --tabs               Use tab-delimited input\n  -q, --quotechar CHAR     Input quote character\n  -u, --quoting MODE       Input quoting mode (0 through 5)\n  -b, --no-doublequote     Disable doubled-quote escaping\n  -p, --escapechar CHAR    Input escape character\n  -e, --encoding NAME      Input encoding (default: UTF-8 with BOM handling)\n  -S, --skipinitialspace   Ignore spaces after input delimiters\n  -z, --maxfieldsize N     Maximum input field size in characters\n  -K, --skip-lines N       Skip initial input lines\n  -H, --no-header-row      Generate column names for headerless input\n  -l, --linenumbers        Prepend line numbers\n      --zero               Use zero-based column numbers\n      --add-bom            Prepend a UTF-8 BOM for Excel compatibility\n  -v, --verbose            Accept verbosity; keep virtual diagnostics\n  -V, --version            Show csvkit compatibility version\n  -h, --help               Show this help\n");
        await flushStdout();
        return { exitCode: 0, accounting: Object.freeze({ ...b.accounting, retainedBytes: 0 }) };
      }
      if (options.addBom) await write("\ufeff");
      if (!options.names) {
        if (!options.columns)
          throw new CsvError(
            "ARGUMENT",
            "You must specify at least one column to search using the -c option."
          );
        if (
          options.regex === undefined &&
          options.file === undefined &&
          options.match === undefined
        )
          throw new CsvError(
            "ARGUMENT",
            "One of -r, -m or -f must be specified, unless using the -n option."
          );
      } else if (options.headerless) {
        await write("RequiredHeaderError: You cannot use --no-header-row with the -n or --names options.\n", true);
        return { exitCode: 1, accounting: Object.freeze({ ...b.accounting, retainedBytes: 0 }) };
      }
      let headers: readonly string[] | undefined;
      if (!options.names && !options.regex && options.file === "-" &&
          (options.filePath ?? "-") === "-") {
        // Both readers share one cursor. Keep only the current producer chunk;
        // hand its unread tail to the match reader as soon as the header ends.
        const producer = context.stdin[Symbol.asyncIterator]();
        let pending = new Uint8Array(), offset = 0, done = false;
        let returned: Promise<IteratorResult<Uint8Array>> | undefined;
        closeStdin = () => returned ??= Promise.resolve().then(() => {
          pending = new Uint8Array();
          done = true;
          return producer.return ? producer.return() : { done: true, value: undefined };
        });
        const cursor: AsyncIterator<Uint8Array> = {
          async next() {
            signal.throwIfAborted();
            while (!done && offset === pending.length) {
              b.charge("work", 1);
              await b.checkpoint();
              const next = await producer.next();
              signal.throwIfAborted();
              if (next.done) { done = true; break; }
              const length = byteExtent.call(next.value) as number;
              context.inputBudget?.check(b.getUsage("inputBytes") + length);
              if (length > b.remaining("inputBytes"))
                throw new CsvError("LIMIT", "inputBytes limit exceeded");
              pending = new Uint8Array(byteBuffer.call(next.value) as ArrayBuffer,
                byteOffset.call(next.value) as number, length);
              offset = 0;
            }
            if (done) return { done: true, value: undefined };
            const end = headers === undefined ? offset + 1 : pending.length;
            const value = pending.subarray(offset, end);
            offset = end;
            return { done: false, value };
          },
          return: closeStdin
        };
        stdin = { [Symbol.asyncIterator]: () => cursor };
      }
      const parser = new CsvParser(options.dialect ?? {}, b),
        set = new Set<string>();
      const prepareMatcher = async (): Promise<ReturnType<typeof createMatcher>> => {
        if (!options.names && !options.regex && options.file !== undefined) {
          const decoder = new TextDecoder("utf-8", { fatal: true }),
            put = (line: string): void => {
              b.charge("work", line.length + 1);
              b.charge("fieldBytes", line.length * 2);
              const value = pythonRstrip(line);
              b.text(value);
              if (!set.has(value)) {
                b.charge("setEntries", 1);
                b.charge("setBytes", value.length * 2 + 32);
                b.charge("retainedBytes", value.length * 2 + 64);
                set.add(value);
              }
            };
          let line = "",
            cr = false;
          const decoded = async (text: string): Promise<void> => {
            b.charge("decodedBytes", text.length * 2);
            for (const char of text) {
              b.charge("work", 1);
              if (char === "\r" || char === "\n") {
                if (!(char === "\n" && cr)) put(line);
                line = "";
                cr = char === "\r";
              } else {
                cr = false;
                b.charge("fieldBytes", (line.length + char.length) * 2);
                b.charge("retainedBytes", (line.length + char.length) * 2);
                b.charge("work", line.length + char.length);
                line += char;
              }
            }
          };
          await consume(options.file === "-" ? stdin : matchSource(), async (bytes) => {
            b.charge("inputBytes", bytes.length);
            b.charge("work", bytes.length);
            b.charge("retainedBytes", bytes.length * 2 + 8);
            let text: string;
            try {
              text = decoder.decode(bytes, { stream: true });
            } catch {
              throw new CsvError("INPUT", "Invalid UTF-8 match file");
            }
            await decoded(text);
          });
          let tail: string;
          try {
            tail = decoder.decode();
          } catch {
            throw new CsvError("INPUT", "Truncated UTF-8 match file");
          }
          await decoded(tail);
          if (line) put(line);
          await closeStdin?.();
        }
        return createMatcher(options, set, b);
      };
      let matcher: ReturnType<typeof createMatcher>;
      let columns: readonly number[] = [];
      const deliver = async (rows: readonly CsvRow[]): Promise<void> => {
        for (const row of rows) {
          signal.throwIfAborted();
          b.charge("work", 1);
          if (headers === undefined) {
            headers = options.headerless
              ? generatedHeaders(row.cells.length + (options.lineNumbers ? 1 : 0), b)
              : row.cells.map(cell => formatCsvCell(cell, b));
            if (options.names) {
              for (let i = 0; i < headers.length; i++)
                await write(`${String(i + (options.zero ? 0 : 1)).padStart(3)}: ${headers[i]}\n`);
              return;
            }
            if (options.lineNumbers && !options.headerless) {
              b.charge("retainedBytes", headers.length * 8 + 32);
              headers = [row.line === 1 ? "line_numbers" : String(row.line - 1), ...headers];
            }
            columns = selectColumns(options.columns!, headers, options.zero ?? false, b,
              { profile: "csvkit-2.2.0-ascii-v1" },
              options.lineNumbers ? 1 : 0);
            matcher = await prepareMatcher();
            await write(serializeRow(headers, b));
            if (!options.headerless) continue;
          }
          const cells = options.lineNumbers
            ? [String(row.line - (options.headerless ? 0 : 1)), ...row.cells]
            : row.cells;
          if (options.lineNumbers) b.charge("retainedBytes", row.cells.length * 8 + 64);
          if (matchesRow(cells, columns, matcher, options.any ?? false, options.invert ?? false, b))
            await write(serializeRow(cells, b));
        }
      };
      await consume(
        openCsvInput(source(options.filePath ?? "-"), options.filePath ?? "-", b, signal),
        async (bytes) => {
          if (options.names) {
            // Stop decoding at the first complete row, even within a producer chunk.
            for (let offset = 0; offset < bytes.length && headers === undefined; offset++) {
              const rows = parser.push(bytes.subarray(offset, offset + 1));
              if (rows.length) await deliver(rows);
            }
          } else await deliver(parser.push(bytes));
        },
        () => Boolean(options.names && headers !== undefined)
      );
      if (!options.names || headers === undefined) await deliver(parser.end());
      if (headers !== undefined && closeStdin) {
        await flushStdout();
        await write("ValueError: I/O operation on closed file.\n", true);
        return { exitCode: 1, accounting: Object.freeze({ ...b.accounting, retainedBytes: 0 }) };
      }
      if (headers === undefined) {
        if (options.names) {
          await write("StopIteration: \n", true);
          return { exitCode: 1, accounting: Object.freeze({ ...b.accounting, retainedBytes: 0 }) };
        }
        if (!closeStdin) await prepareMatcher();
        await write(serializeRow([], b));
      }
      await flushStdout();
      return { exitCode: 0, accounting: Object.freeze({ ...b.accounting, retainedBytes: 0 }) };
    } catch (error) {
      signal.throwIfAborted();
      await flushStdout();
      if (!(error instanceof CsvError) && !(error instanceof FsError)) throw error;
      const prefix = error instanceof CsvError && /^(ColumnIdentifierError|TypeError):/.test(error.message) ? "" : "error: ";
      await write(error instanceof CsvgrepArgumentError
        ? `${usage}csvgrep: error: ${error.message}\n`
        : `${prefix}${error.message}\n`, true);
      return {
        exitCode: error instanceof CsvError && error.code === "ARGUMENT" ? 2 : 1,
        accounting: Object.freeze({ ...b.accounting, retainedBytes: 0 })
      };
    } finally {
      try { await closeStdin?.(); }
      finally {
        try { await matchFile?.release(); }
        finally { b.dispose(); }
      }
    }
  });
  try {
    return await task;
  } finally {
    try {
      await cleanup();
    } finally {
      context.signal.throwIfAborted();
    }
  }
}
export function createCsvgrepCommand(options: CsvgrepCommandOptions = {}): Omit<
  CommandDefinition,
  "execute"
> & {
  readonly execute: (context: CommandContext) => Promise<CsvgrepResult>;
} {
  const configuration = Object.freeze({ ...options, limits: Object.freeze({ ...options.limits }) });
  return Object.freeze({
    name: "csvgrep",
    runtimeIdentity: commandRuntimeIdentity,
    description: "Filter CSV rows using selected decoded cells",
    execute(context: CommandContext) {
      return csvgrep(context, undefined, configuration);
    }
  });
}
export const csvgrepCommand = createCsvgrepCommand();
export function csvgrepCommands(options: CsvgrepCommandsOptions = {}): VirtualShellPlugin {
  const commands = createCsvgrepCommands(options);
  const replace = options.replace ?? false;
  return {
    name: "csvgrep",
    setup(host) {
      for (const command of commands) host.commands.register(command, { replace });
    }
  };
}

export type CsvgrepCommandsOptions = CsvgrepCommandOptions;

export function createCsvgrepCommands(options: CsvgrepCommandsOptions = {}): readonly CommandDefinition[] {
  return Object.freeze([createCsvgrepCommand(options)]);
}
