import { parseFormattedDate } from "./input-format.js";
import { adjustDate, isEpochSeconds, type DateAdjustment, parseAdjustment } from "./adjustments.js";
import { utf8ByteLength } from "safe-bash-byte-engine";
import { FsError, getCommandArguments, shellValueByteLength, shellValueByteSlice, statFusePath } from "safe-bash-contracts";
import { input as fileInput, lines, pathOf } from "safe-bash-io-engine/internal";
import { quoteShellOperand, writeDiagnostic } from "safe-bash-contracts/escaping";
import { TimeZone, boundedInstant, millisecondsInstant, parseDate } from "safe-bash-calendar-engine/time-env/calendar";
import { DateFormatMemory, formatDate } from "safe-bash-calendar-engine/time-env/format";
import { checkSize, command, CommandFailure, emit, ownEnvironment, timeEnvExecutorSettings, type Settings, type TimeEnvLimits } from "safe-bash-calendar-engine/time-env/shared";

interface DateArguments {
  readonly input?: string;
  readonly inputFormat?: string;
  readonly reference?: string;
  readonly file?: string;
  readonly utc: boolean;
  readonly debug?: boolean;
  readonly resolution?: boolean;
  readonly epochReference?: boolean;
  readonly adjustments?: readonly DateAdjustment[];
  readonly format: string | undefined;
  readonly formatIndex?: number;
  readonly rfcEmail?: boolean;
  readonly informational?: "help" | "version";
}

const longOptions = [
  ["--help"], ["--version"], ["--utc", "--uct", "--universal"],
  ["--date"], ["--debug"], ["--reference"], ["--resolution"], ["--file"],
  ["--iso-8601"], ["--rfc-email", "--rfc-2822", "--rfc-822"], ["--rfc-3339"], ["--set"],
];

function parseArguments(args: readonly string[], posixlyCorrect: boolean, checkBudget?: () => void): DateArguments {
  let input: string | undefined, reference: string | undefined, format: string | undefined, style: string | undefined;
  let utc = false, ended = false, rfcEmail = false, noSet = false, debug = false, resolution = false;
  let shortFile: string | undefined, hasLongFile = false;
  const operands: number[] = [];
  let formatIndex: number | undefined;
  let file: string | undefined;
  let epochReference = false;
  const adjustments: DateAdjustment[] = [];
  const formatted = (value: string): void => {
    if (style !== undefined) throw new CommandFailure("multiple output formats specified");
    style = value;
  };
  const iso = (value: string): string => {
    if (value) {
      if ("date".startsWith(value)) return "%F";
      if ("hours".startsWith(value)) return "%FT%H%:z";
      if ("minutes".startsWith(value)) return "%FT%H:%M%:z";
      if ("seconds".startsWith(value)) return "%FT%T%:z";
      if ("ns".startsWith(value)) return "%FT%T,%N%:z";
    }
    throw new CommandFailure(`unsupported ISO precision: ${value}`);
  };
  for (let index = 0; index < args.length; index++) {
    checkBudget?.();
    const argument = args[index]!;
    if (!ended && argument === "--") { ended = true; continue; }
    if (!ended && argument.startsWith("--")) {
      const separator = argument.indexOf("=");
      const supplied = separator < 0 ? argument : argument.slice(0, separator);
      const exact = longOptions.find(options => options.includes(supplied));
      const matches = exact ? [exact] : longOptions.filter(options => options.some(option => option.startsWith(supplied)));
      if (matches.length > 1) throw new CommandFailure(`ambiguous option: ${supplied}`);
      const name = matches[0]?.[0] ?? supplied;
      const attached = separator < 0 ? undefined : argument.slice(separator + 1);
      const required = (): string => {
        const value = attached ?? args[++index];
        if (value === undefined) throw new CommandFailure(`option requires an argument: ${supplied}`);
        return value;
      };
      if (["--help", "--version", "--utc", "--rfc-email", "--debug", "--resolution"].includes(name) && attached !== undefined) {
        throw new CommandFailure(`option does not allow an argument: ${supplied}`);
      }
      switch (name) {
        case "--help": return { utc, format: "", informational: "help" };
        case "--version": return { utc, format: "", informational: "version" };
        case "--utc": utc = true; break;
        case "--debug": debug = true; break;
        case "--resolution": resolution = true; break;
        case "--date": input = required(); break;
        case "--reference": reference = required(); epochReference = false; break;
        case "--file": file = required(); hasLongFile = true; break;
        case "--iso-8601": formatted(iso(attached ?? "date")); break;
        case "--rfc-email": formatted("%a, %d %b %Y %T %z"); rfcEmail = true; break;
        case "--rfc-3339": {
          const precision = required();
          if (!precision || !["date", "seconds", "ns"].some(item => item.startsWith(precision))) {
            throw new CommandFailure(`unsupported RFC3339 precision: ${precision}`);
          }
          formatted("date".startsWith(precision) ? "%F" : "ns".startsWith(precision) ? "%F %T.%N%:z" : "%F %T%:z");
          break;
        }
        case "--set": throw new CommandFailure("setting clocks is unsupported");
        default: throw new CommandFailure(`unsupported option: ${name}`);
      }
    } else if (!ended && argument.startsWith("-") && argument !== "-") {
      for (let position = 1; position < argument.length; position++) {
        checkBudget?.();
        const flag = argument[position]!;
        if (flag === "u") utc = true;
        else if (flag === "j") noSet = true;
        else if (flag === "R") { formatted("%a, %d %b %Y %T %z"); rfcEmail = true; }
        else if (flag === "I") { formatted(iso(argument.slice(position + 1) || "date")); break; }
        else if (flag === "d" || flag === "r" || flag === "f" || flag === "v") {
          const value = argument.slice(position + 1) || args[++index];
          if (value === undefined) throw new CommandFailure(`option requires an argument: -${flag}`);
          if (flag === "d") input = value;
          else if (flag === "r") { reference = value; epochReference = true; }
          else if (flag === "v") adjustments.push(parseAdjustment(value));
          else file = shortFile = value;
          break;
        } else if (flag === "s") throw new CommandFailure("setting clocks is unsupported");
        else throw new CommandFailure(`unsupported option: -${flag}`);
      }
    } else {
      if (posixlyCorrect) ended = true;
      operands.push(index);
    }
  }
  const inputFormat = noSet ? shortFile : undefined;
  if (inputFormat !== undefined) {
    if (input !== undefined || reference !== undefined || hasLongFile) throw new CommandFailure("BSD input format, --date, --reference and --file are mutually exclusive");
    file = undefined;
    const inputIndex = operands.shift();
    input = inputIndex === undefined ? undefined : args[inputIndex];
    if (input === undefined) throw new CommandFailure("BSD -j -f requires an input operand");
  }
  for (const index of operands) {
    const operand = args[index]!;
    checkBudget?.();
    if (format !== undefined) throw new CommandFailure(`extra operand ${quoteShellOperand(operand)}\nTry 'date --help' for more information.`);
    if (!operand.startsWith("+")) throw new CommandFailure("expected +FORMAT; clock-setting operands are unsupported");
    format = operand.slice(1);
    formatIndex = index;
  }
  if (input !== undefined && reference !== undefined) throw new CommandFailure("--date and --reference are mutually exclusive");
  if (file !== undefined && (input !== undefined || reference !== undefined)) throw new CommandFailure("--file, --date and --reference are mutually exclusive");
  if (format !== undefined && style !== undefined) throw new CommandFailure("multiple output formats specified");
  if (resolution && (input !== undefined || reference !== undefined || file !== undefined)) {
    throw new CommandFailure("--resolution, --date, --reference and --file are mutually exclusive");
  }
  return { utc, debug, resolution, epochReference, adjustments, rfcEmail, format: format ?? style ?? (resolution ? "%s.%N" : undefined),
    ...(formatIndex === undefined ? {} : { formatIndex }),
    ...(inputFormat === undefined ? {} : { inputFormat }),
    ...(input === undefined ? {} : { input }), ...(reference === undefined ? {} : { reference }),
    ...(file === undefined ? {} : { file }) };
}

export function createDateWithSettings(configuration: Settings) {
  new TimeZone(configuration.defaultTimeZone);
  return command("date", configuration, async context => {
    const parsed = parseArguments(context.args, ownEnvironment(context, "POSIXLY_CORRECT") !== undefined, context.checkBudget);
    if (parsed.informational) {
      await emit(context, parsed.informational === "version" ? "date (safe-bash virtual command)\n"
        : "Usage: date [-uj] [-d DATE | -r FILE_OR_SECONDS | -f FILE] [-v[+|-]VALUE[ymwdHMS] | -v[+|-]NAME] [+FORMAT]\nBSD input: date -j -f INPUT_FORMAT INPUT [+FORMAT]\n-f, --file=FILE reads one date per line; FILE - reads stdin; -j makes short -f an input format.\nAlso: -I[date|hours|minutes|seconds|ns], -R, --rfc-3339=PRECISION\n--resolution prints virtual clock precision; --debug explains parsing on stderr.\nLong options accept unambiguous abbreviations.\nDATE accepts @seconds, ISO calendar/time, RFC dates, now/today/yesterday/tomorrow, and integer seconds/minutes/hours relative to now.\nVirtual TZ defaults to UTC; no clock setting or host-locale parsing.\n", configuration.limits);
      return 0;
    }
    using formatMemory = new DateFormatMemory(context.memoryBudget);
    let format: string | Uint8Array | undefined = parsed.format;
    if (parsed.formatIndex !== undefined) {
      const value = getCommandArguments(context).values[parsed.formatIndex]!;
      if (typeof value !== "string") {
        const length = shellValueByteLength(value);
        formatMemory.reserve(length - 1);
        format = shellValueByteSlice(value, 1, length);
      }
    }
    const locale = parsed.rfcEmail ? "C" : ownEnvironment(context, "LC_ALL") || ownEnvironment(context, "LC_TIME") || ownEnvironment(context, "LANG") || "C";
    const zoneName = parsed.utc ? "UTC" : ownEnvironment(context, "TZ") ?? configuration.defaultTimeZone;
    const zone = new TimeZone(zoneName);
    let current: bigint | undefined;
    const now = (): bigint => { context.checkBudget?.(); return current ??= millisecondsInstant(configuration.clock()); };
    let outputBytes = 0;
    const diagnostic = async (message: string): Promise<void> => {
      context.checkBudget?.();
      const value = `date: ${message}\n`;
      outputBytes += utf8ByteLength(value);
      checkSize(outputBytes, configuration.limits.maxOutputBytes, "output");
      await writeDiagnostic(context.stderr, value, context.signal);
    };
    const print = async (instant: bigint): Promise<void> => {
      instant = adjustDate(instant, parsed.adjustments ?? [], zone, context.checkBudget);
      if (parsed.debug) {
        for (const [format, suffix] of [["%s.%N", " (epoch-seconds)"], ["%F %T %:z", ""]]) {
          using memory = new DateFormatMemory(context.memoryBudget);
          const value = formatDate(format, instant, zone, configuration.limits, "C", undefined, context.checkBudget, memory);
          await diagnostic(`final: ${value.trimEnd()}${suffix}`);
        }
        await diagnostic(`output format: ${JSON.stringify(parsed.format ?? "%a %b %e %H:%M:%S %Z %Y")}`);
      }
      using memory = new DateFormatMemory(context.memoryBudget);
      const value = formatDate(format, instant, zone, configuration.limits, locale, configuration.clockResolutionNanoseconds, context.checkBudget, memory);
      outputBytes += typeof value === "string" ? utf8ByteLength(value) : value.length;
      checkSize(outputBytes, configuration.limits.maxOutputBytes, "output");
      await emit(context, value, configuration.limits);
    };
    if (parsed.debug) {
      await diagnostic(`timezone: ${JSON.stringify(zoneName)}`);
      if (parsed.file === undefined) {
        await diagnostic(`${parsed.reference === undefined ? "input" : "reference"}: ${JSON.stringify(parsed.reference ?? parsed.input ?? (parsed.resolution ? "clock resolution" : "now"))}`);
        if (parsed.inputFormat !== undefined) await diagnostic(`input format: ${JSON.stringify(parsed.inputFormat)}`);
      }
    }
    if (parsed.file !== undefined) {
      let exitCode = 0;
      const source = async function* () {
        let inputBytes = 0;
        try {
          for await (const chunk of fileInput(context, parsed.file!)) {
            context.checkBudget?.();
            inputBytes += chunk.length;
            context.inputBudget?.check(inputBytes);
            yield chunk;
            context.checkBudget?.();
          }
        }
        catch (error) {
          context.signal.throwIfAborted();
          context.checkBudget?.();
          if (error instanceof FsError && error.code !== "EFBIG") throw new CommandFailure(error.message);
          throw error;
        }
      };
      for await (const line of lines(source(), 10, undefined,
        size => { context.checkBudget?.(); checkSize(size, configuration.limits.maxArgumentBytes, "date input line"); })) {
        context.checkBudget?.();
        let instant: bigint;
        // Admission above counts the entire record, including its ignored NUL suffix.
        const nul = line.bytes.indexOf(0);
        const bytes = nul < 0 ? line.bytes : line.bytes.subarray(0, nul);
        // Each input byte needs at most one UTF-16 code unit, including replacement characters.
        const release = context.memoryBudget?.reserve(bytes.byteLength * 2);
        let input = "";
        try {
          context.signal.throwIfAborted();
          context.checkBudget?.();
          input = new TextDecoder().decode(bytes);
          if (parsed.debug) await diagnostic(`input: ${JSON.stringify(input)}`);
          instant = parseDate(input, zone, now, context.checkBudget);
        }
        catch (error) {
          context.signal.throwIfAborted();
          context.checkBudget?.();
          if (!(error instanceof CommandFailure)) throw error;
          const message = error.message.includes(input.trim()) ? error.message : `${error.message}: ${input}`;
          await writeDiagnostic(context.stderr, `date: ${message}\n`, context.signal);
          exitCode = 1;
          continue;
        } finally { release?.(); }
        await print(instant);
      }
      return exitCode;
    }
    let instant: bigint;
    if (parsed.reference !== undefined) {
      context.checkBudget?.();
      try {
        if (!parsed.reference) throw new FsError("ENOENT", { path: parsed.reference });
        const stat = await statFusePath(context.fs, pathOf(context, parsed.reference), { signal: context.signal });
        context.signal.throwIfAborted();
        context.checkBudget?.();
        if (stat.mtimeNs === undefined) throw new FsError("ENOTSUP", { path: parsed.reference, message: "file modification time is unavailable" });
        instant = boundedInstant(stat.mtimeNs);
      } catch (error) {
        context.signal.throwIfAborted();
        context.checkBudget?.();
        if (error instanceof FsError && error.code === "ENOENT" && parsed.epochReference && isEpochSeconds(parsed.reference)) {
          instant = parseDate("@" + parsed.reference, zone, now, context.checkBudget);
        } else {
          if (error instanceof FsError) throw new CommandFailure(error.message);
          throw error;
        }
      }
    } else instant = parsed.resolution ? BigInt(configuration.clockResolutionNanoseconds) : parsed.input === undefined ? now() : parsed.inputFormat === undefined ? parseDate(parsed.input, zone, now, context.checkBudget)
      : parseFormattedDate(parsed.input, parsed.inputFormat, zone, now, context.checkBudget);
    await print(instant);
    return 0;
  });
}

const DEFAULT_SYNC_DATE_LIMITS: TimeEnvLimits = Object.freeze({
  maxArguments: Infinity,
  maxArgumentBytes: Infinity,
  maxOutputBytes: Infinity,
  maxEnvironmentEntries: Infinity,
  maxFormatWidth: Infinity,
});

export function evalSyncDate(
  args: readonly string[],
  tzEnv: string | undefined,
  execFn?: unknown,
  readFileSync?: (filePath: string) => Uint8Array | undefined,
  _statMtimeMsSync?: (filePath: string) => number | undefined,
  stdinBytes?: Uint8Array,
  locale = "C",
): string | undefined {
  const cfg = execFn ? timeEnvExecutorSettings.get(execFn as never) : undefined;
  if (execFn && !cfg) return undefined;
  const limits = cfg?.limits ?? DEFAULT_SYNC_DATE_LIMITS;
  if (args.length > limits.maxArguments) return undefined;
  let argBytes = 0;
  for (let i = 0; i < args.length; i++) {
    argBytes += utf8ByteLength(args[i]!);
    if (argBytes > limits.maxArgumentBytes) return undefined;
  }
  try {
    // Without the command environment, only accept option order valid in both modes.
    const parsed = parseArguments(args, true);
    if (parsed.informational || parsed.debug) {
      return undefined;
    }
    // Millisecond metadata cannot preserve reference-file nanoseconds. Async
    // stat also distinguishes missing files from permission and provider errors.
    if (parsed.reference !== undefined) return undefined;
    const zone = new TimeZone(parsed.utc ? "UTC" : tzEnv ?? cfg?.defaultTimeZone ?? "UTC");
    const clock = cfg?.clock ?? Date.now;
    let current: bigint | undefined;
    const now = (): bigint => (current ??= millisecondsInstant(clock()));
    if (parsed.file !== undefined) {
      const fBytes = parsed.file === "-" ? stdinBytes : readFileSync?.(parsed.file);
      if (!fBytes || fBytes.byteLength > 16384 || fBytes.includes(0)) return undefined;
      const text = new TextDecoder("utf-8", { fatal: true }).decode(fBytes);
      const rawLines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : (text.length === 0 ? [] : text.split("\n"));
      let out = "", outputBytes = 0;
      for (const line of rawLines) {
        if (utf8ByteLength(line) > limits.maxArgumentBytes) return undefined;
        const inst = parseDate(line, zone, now);
        const value = formatDate(parsed.format, adjustDate(inst, parsed.adjustments ?? [], zone), zone, limits, parsed.rfcEmail ? "C" : locale, cfg?.clockResolutionNanoseconds);
        outputBytes += utf8ByteLength(value);
        if (outputBytes > limits.maxOutputBytes) return undefined;
        out += value;
      }
      return out.includes("\0") ? undefined : out;
    }
    const instant = parsed.resolution ? BigInt(cfg?.clockResolutionNanoseconds ?? 1_000_000) : parsed.input === undefined ? now() : parsed.inputFormat === undefined ? parseDate(parsed.input, zone, now)
      : parseFormattedDate(parsed.input, parsed.inputFormat, zone, now);
    const out = formatDate(parsed.format, adjustDate(instant, parsed.adjustments ?? [], zone), zone, limits, parsed.rfcEmail ? "C" : locale, cfg?.clockResolutionNanoseconds);
    if (utf8ByteLength(out) > limits.maxOutputBytes || out.includes("\0")) return undefined;
    return out;
  } catch {
    return undefined;
  }
}
