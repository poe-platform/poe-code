import { writeDiagnostic } from "safe-bash-contracts/escaping";
import { createBufferedOutput, getCommandArguments, type CommandContext, type CommandResult, type CommandDefinition, type VirtualShellPlugin } from "safe-bash-contracts";
import { define, escapeBytes, output, requireOperands, UsageError } from "safe-bash-io-engine/internal";
import { filesystemOutputBudgets } from "safe-bash-contracts/filesystem-output-budget";
import { yieldTurn } from "safe-bash-contracts/yield";
import { numericLocale } from "./locale.js";
import { printfInteger } from "./printf-integer.js";
import { formatFloat, formatInteger, quotedNumber } from "./numeric.js";
import { parsePrintfDirective } from "./printf-format.js";
import { quotePrintf } from "./printf-quote.js";
import { widePrintf } from "./printf-wide.js";
import { printfTime } from "./printf-time.js";
import { characterEncoding, encodeLocale, legacyEscapes, legacyQuote, legacyWide } from "./character-locale.js";
import { decode } from "safe-bash-command-iconv/codec";

export interface PrintfLimits {
  readonly maxWidth: number;
  readonly maxPrecision: number;
}

export interface PrintfCommandsOptions {
  readonly replace?: boolean;
  readonly limits?: Partial<PrintfLimits>;
}

const defaultLimits: PrintfLimits = {maxWidth: 1_000_000, maxPrecision: 1000};
export const printfCommandLimits = new WeakMap<CommandDefinition['execute'], PrintfLimits>();

export interface PrintfState {
  offset: number;
  argument: number;
  passStart: number;
  count: number;
  exitCode: number;
  stopped: boolean;
}

export type PrintfStep = { kind: "continue" } | { kind: "count"; name: string; count: number } | { kind: "done"; exitCode: number };

/** Advance one literal or directive. Persist the cursor after the returned output
 * and count assignment have committed; arguments, environment, limits and shell
 * start time belong to the caller and must be retained alongside the cursor. */
export async function advancePrintf(context: CommandContext, state: PrintfState, shellStartedAt: number, limits: PrintfLimits = defaultLimits, resolveNumericLocale = numericLocale): Promise<PrintfStep> {
  context.signal.throwIfAborted();
  context.checkBudget?.();
  if (state.stopped) return { kind: "done", exitCode: state.exitCode };
  const arguments_ = getCommandArguments(context);
  const args = arguments_.args;
  const formatIndex = args[0] === "--" ? 1 : 0;
  requireOperands(args, formatIndex + 1);
  const format = args[formatIndex]!;
  if (format.startsWith("-v") && formatIndex === 0) throw new UsageError("-v requires shell variable assignment support");
  if (format.startsWith("-") && format !== "-" && formatIndex === 0) throw new UsageError(`invalid option '${format}'`);
  const rawFormat = typeof arguments_.values[formatIndex] === "string" ? undefined : arguments_.bytes(formatIndex)!;
  const formatLength = rawFormat?.length ?? format.length;
  const locale = context.env.LC_ALL || context.env.LC_CTYPE || context.env.LANG || "C.UTF-8";
  const numeric = resolveNumericLocale(context.env.LC_ALL || context.env.LC_NUMERIC || context.env.LANG || "C");
  const codec = characterEncoding(locale);
  const legacy = codec !== "ascii" && codec !== "utf8";
  const escapeErrors: string[] = [];
  const unicode = { utf8: codec === "utf8", missingDigit: (escape: string) => { escapeErrors.push(escape); } };
  const quotedOperand = (index: number): number => {
    const bytes = arguments_.bytes(index)?.subarray(1) ?? new Uint8Array();
    if (legacy && bytes.length) {
      const unit = decode(bytes, 0, codec, false);
      return "error" in unit || unit.value === undefined ? bytes[0]! : unit.value;
    }
    return quotedNumber(bytes, unicode.utf8);
  };
  let { offset, argument, passStart, count, exitCode } = state;
  let stopped: boolean = false;
  const stdout = context.stdout;
  context = { ...context, stdout: { async write(bytes) { await stdout.write(bytes); count += bytes.byteLength; } } };
  try {
    if (offset === formatLength) {
      if (argument === passStart || argument + formatIndex >= args.length) {
        stopped = true;
        return { kind: "done", exitCode };
      }
      offset = 0; passStart = argument; count = 0;
    }
    if (rawFormat ? rawFormat[offset] !== 37 : format[offset] !== "%") {
      const end = rawFormat ? rawFormat.indexOf(37, offset) : format.indexOf("%", offset);
      const limit = end < 0 ? formatLength : end;
      const literal = rawFormat ? rawFormat.subarray(offset, limit) : format.slice(offset, limit);
      const escaped = escapeBytes(legacy ? await legacyEscapes(literal, codec, context.signal) : literal, false, false, unicode, true);
      for (const escape of escapeErrors.splice(0)) await writeDiagnostic(context.stderr, `printf: missing ${escape === "x" ? "hex" : "unicode"} digit for \\${escape}\n`, context.signal);
      await output(context, escaped.bytes);
      stopped = escaped.stop;
      offset += literal.length;
      return { kind: "continue" };
    }
    if (rawFormat ? rawFormat[offset + 1] === 37 : format[offset + 1] === "%") { await output(context, "%"); offset += 2; return { kind: "continue" }; }
    const directive = await parsePrintfDirective(rawFormat ?? format, offset, context.signal);
    offset = directive.end;
    let flags = directive.flags;
    const dynamic = async (): Promise<number> => {
      const index = formatIndex + argument++;
      const token = args[index] ?? "0";
      const numericOperand = token.startsWith("'") || token.startsWith('"') ? String(quotedOperand(index)) : token;
      const parsed = printfInteger(numericOperand, false);
      if (parsed.error) {
        await writeDiagnostic(context.stderr, `printf: '${token}': ${parsed.error}\n`, context.signal);
        exitCode = 1;
      }
      const number = Number(parsed.value);
      if (!Number.isSafeInteger(number)) throw new UsageError(`invalid width or precision '${token}'`);
      return number;
    };
    const suppliedWidth = directive.width === "*" ? await dynamic() : directive.width;
    if (suppliedWidth < 0) flags += "-";
    const width = Math.abs(suppliedWidth);
    const suppliedPrecision = directive.precision === "*" ? await dynamic() : directive.precision;
    const precision = suppliedPrecision !== undefined && suppliedPrecision < 0 ? undefined : suppliedPrecision;
    if (directive.warning !== undefined) {
      await writeDiagnostic(context.stderr, `printf: ${directive.warning}\n`, context.signal);
      await output(context, "%");
      return { kind: "continue" };
    }
    if (width > limits.maxWidth || (precision ?? 0) > limits.maxPrecision) throw new UsageError("format width or precision is too large");
    const specifier = codec !== "ascii" && directive.wide && (directive.specifier === "s" || directive.specifier === "c")
      ? directive.specifier.toUpperCase() : directive.specifier;
    if (/[fFeEgGaA]/u.test(specifier) && (precision ?? 0) > 100) throw new UsageError("floating-point precision is too large");
    const suppliedIndex = formatIndex + argument++;
    const supplied = args[suppliedIndex] ?? "";
    if ("fFeEgGaA".includes(specifier)) {
      const operand = supplied.startsWith("'") || supplied.startsWith('"') ? String(quotedOperand(suppliedIndex)) : suppliedIndex < args.length ? supplied : "0";
      const result = formatFloat(operand, specifier, precision, flags, width, numeric);
      if (result.error) {
        const operand = result.error === "Numerical result out of range" ? supplied : `'${supplied}'`;
        await writeDiagnostic(context.stderr, `printf: ${operand}: ${result.error}\n`, context.signal);
        exitCode = 1;
      }
      await output(context, result.text);
      return { kind: "continue" };
    }
    if (specifier === "n") {
      if (supplied) {
        return { kind: "count", name: supplied, count };
      }
      return { kind: "continue" };
    }
    if (specifier === "T") {
      const operand = supplied.startsWith("'") || supplied.startsWith('"') ? String(quotedOperand(suppliedIndex)) : supplied;
      const parsed = printfInteger(suppliedIndex < args.length ? operand : "-1", false);
      if (parsed.error) {
        if (parsed.error === "Numerical result out of range") {
          await writeDiagnostic(context.stderr, `printf: '${supplied}': ${parsed.error}\n`, context.signal);
        } else {
          const location = context as CommandContext & { scriptName?: string; diagnosticLine?: number };
          const prefix = location.scriptName === undefined && location.diagnosticLine === undefined
            ? "" : `${location.scriptName ?? "shell"}: line ${location.diagnosticLine ?? 1}: `;
          const kind = supplied.startsWith("0x") ? "hex "
            : supplied[0] === "0" && supplied.charCodeAt(1) >= 48 && supplied.charCodeAt(1) <= 57 ? "octal " : "";
          await writeDiagnostic(context.stderr, `${prefix}printf: ${supplied}: invalid ${kind}number\n`, context.signal);
        }
        exitCode = 1;
      }
      const seconds = parsed.value === -1n ? BigInt(Math.floor(Date.now() / 1000))
        : parsed.value === -2n ? BigInt(Math.floor(shellStartedAt / 1000)) : parsed.value;
      const formatted = await printfTime(directive.timeFormat || "%X", seconds, context.env, context.signal);
      const timeCodec = characterEncoding(context.env.LC_ALL || context.env.LC_TIME || context.env.LANG || "C");
      const bytes = (await encodeLocale(formatted, timeCodec, context.signal)).subarray(0, precision);
      const padding = " ".repeat(Math.max(0, width - bytes.length));
      if (!flags.includes("-")) await output(context, padding);
      await output(context, bytes);
      if (flags.includes("-")) await output(context, padding);
      return { kind: "continue" };
    }
    if (specifier === "S" || specifier === "C") {
      const suppliedBytes = arguments_.bytes(suppliedIndex) ?? new Uint8Array();
      const wide = legacy ? await legacyWide(suppliedBytes, codec, specifier === "C", precision, context.signal)
        : unicode.utf8 ? await widePrintf(suppliedBytes, specifier === "C", precision, context.signal)
        : specifier === "C" ? { bytes: suppliedBytes.length ? suppliedBytes.subarray(0, 1) : Uint8Array.of(0), characters: 1 }
        : { bytes: suppliedBytes.subarray(0, precision), characters: Math.min(suppliedBytes.length, precision ?? suppliedBytes.length) };
      if (codec === "ascii" && wide.bytes.some(byte => byte >= 128)) {
        await writeDiagnostic(context.stderr, "printf: Invalid or incomplete multibyte or wide character\n", context.signal);
        exitCode = 1; stopped = true; return { kind: "done", exitCode };
      }
      const padding = " ".repeat(Math.max(0, width - wide.characters));
      if (!flags.includes("-")) await output(context, padding);
      await output(context, wide.bytes);
      if (flags.includes("-")) await output(context, padding);
      return { kind: "continue" };
    }
    if (specifier === "b" || specifier === "s") {
      const suppliedValue = arguments_.values[suppliedIndex] ?? "";
      const raw = specifier === "b" && typeof suppliedValue === "string" ? suppliedValue : arguments_.bytes(suppliedIndex) ?? new Uint8Array();
      const escaped = specifier === "b" ? escapeBytes(legacy ? await legacyEscapes(raw, codec, context.signal) : raw, true, true, unicode) : { bytes: raw as Uint8Array, stop: false };
      for (const escape of escapeErrors.splice(0)) await writeDiagnostic(context.stderr, `printf: missing ${escape === "x" ? "hex" : "unicode"} digit for \\${escape}\n`, context.signal);
      const bytes = escaped.bytes.subarray(0, precision);
      const padding = " ".repeat(Math.max(0, width - bytes.length));
      if (!flags.includes("-")) await output(context, padding);
      await output(context, bytes);
      if (flags.includes("-")) await output(context, padding);
      stopped = escaped.stop;
      return { kind: "continue" };
    }
    if (specifier === "c") {
      const byte = arguments_.bytes(suppliedIndex)?.subarray(0, 1);
      const padding = " ".repeat(Math.max(0, width - 1));
      if (!flags.includes("-")) await output(context, padding);
      await output(context, byte?.length ? byte : Uint8Array.of(0));
      if (flags.includes("-")) await output(context, padding);
      return { kind: "continue" };
    }
    if (specifier === "q" || specifier === "Q") {
      const suppliedBytes = arguments_.bytes(suppliedIndex) ?? new Uint8Array();
      const selected = specifier === "Q" ? suppliedBytes.subarray(0, precision) : suppliedBytes;
      const quoted = legacy ? await legacyQuote(selected, codec, context.signal, flags.includes("#"))
        : await quotePrintf(selected, unicode.utf8, context.signal, flags.includes("#"));
      const bytes = specifier === "Q" ? quoted : quoted.subarray(0, precision);
      const padding = " ".repeat(Math.max(0, width - bytes.length));
      if (!flags.includes("-")) await output(context, padding);
      await output(context, bytes);
      if (flags.includes("-")) await output(context, padding);
      return { kind: "continue" };
    }
    const unsigned = "uoxX".includes(specifier);
    const numericOperand = supplied.startsWith("'") || supplied.startsWith('"') ? String(quotedOperand(suppliedIndex)) : supplied;
    const parsed = printfInteger(suppliedIndex < args.length ? numericOperand : "0", unsigned);
    if (parsed.error) {
      await writeDiagnostic(context.stderr, `printf: '${supplied}': ${parsed.error}\n`, context.signal);
      exitCode = 1;
    }
    const text = formatInteger(parsed.value, specifier, precision, flags, width, numeric);
    await output(context, text);
    return { kind: "continue" };
  } catch (error) {
    stopped = true; exitCode = 1;
    throw error;
  } finally {
    Object.assign(state, { offset, argument, passStart, count, exitCode, stopped });
  }
}

export async function formatPrintf(context: CommandContext, shellStartedAt = (context as CommandContext & { shellStartedAt?: number }).shellStartedAt ?? Date.now(), assignCount?: (name: string, count: number) => Promise<void>, limits: PrintfLimits = defaultLimits): Promise<CommandResult> {
  context.signal.throwIfAborted();
  context.checkBudget?.();
  const argumentValues = getCommandArguments(context);
  const state: PrintfState = { offset: 0, argument: 1, passStart: 1, count: 0, exitCode: 0, stopped: false };
  const original = context;
  const chunkSize = 16_384;
  const buffered = createBufferedOutput(original.stdout, original.signal, chunkSize);
  const parentBudget = original.registerCleanup && filesystemOutputBudgets.get(original.registerCleanup);
  // Pipes expose each fragment so early consumer closure keeps its status.
  const pipe = (original.stdout as CommandContext["stdout"] & { isPipeStage?: boolean }).isPipeStage;
  const remainingBytes = (): number => pipe ? 0 : !parentBudget ? Infinity
    : "remainingBytes" in parentBudget && typeof parentBudget.remainingBytes === "function" ? parentBudget.remainingBytes() : 0;
  let pendingBytes = 0;
  let releaseMemory: (() => void) | undefined;
  let allocated = false;
  let work = 0;
  let numeric: { name: string; value: ReturnType<typeof numericLocale> } | undefined;
  const resolveNumericLocale = (name: string): ReturnType<typeof numericLocale> => {
    // Keep derived locale data within this invocation, outside the saved cursor.
    // Count assignments and output callbacks may change the effective locale.
    if (numeric?.name !== name) numeric = { name, value: numericLocale(name) };
    return numeric.value;
  };
  const flush = async (): Promise<void> => {
    await buffered.flush();
    pendingBytes = 0;
  };
  context = { ...context,
    args: argumentValues.args, argumentValues,
    stdout: { async write(bytes) {
      if (!bytes.length) return;
      // Retain the original fragment's admission boundary when it cannot fit
      // the parent allowance, or an older host cannot expose that allowance.
      if (pendingBytes + bytes.length > remainingBytes()) await flush();
      if (bytes.length > remainingBytes() - pendingBytes) {
        await output(original, bytes);
      } else {
        if (!allocated) {
          // The shared buffer and its in-flight owned copy are both bounded.
          releaseMemory = original.memoryBudget?.reserve(2 * chunkSize);
          allocated = true;
        }
        await buffered.write(bytes);
        pendingBytes = (pendingBytes + bytes.length) % chunkSize;
      }
    } },
    stderr: { async write(bytes) {
      await flush();
      await original.stderr.write(bytes);
    } },
  };
  try {
    for (;;) {
      if (++work % 1024 === 0) await yieldTurn(context.signal);
      const event = await advancePrintf(context, state, shellStartedAt, limits, resolveNumericLocale);
      if (event.kind === "done") return { exitCode: event.exitCode };
      if (event.kind === "count") {
        if (!assignCount) throw new UsageError("%n requires a shell variable assignment handler");
        await flush();
        await assignCount(event.name, event.count);
      }
    }
  } finally {
    try { if (!context.signal.aborted) await flush(); }
    finally { releaseMemory?.(); }
  }
}

export function createPrintfCommand(options: PrintfCommandsOptions = {}): CommandDefinition {
  const limits = Object.freeze({...defaultLimits, ...options.limits});
  for (const name of ["maxWidth", "maxPrecision"] as const) {
    const value = limits[name];
    if (!Number.isSafeInteger(value) || value < 0 || value > defaultLimits[name]) {
      throw new RangeError(`${name} must be an integer between 0 and ${defaultLimits[name]}`);
    }
  }
  const command = define("printf", context => formatPrintf(context, undefined, undefined, limits), 1, 1);
  printfCommandLimits.set(command.execute, limits);
  return command;
}

export function createPrintfCommands(options: PrintfCommandsOptions = {}): readonly CommandDefinition[] {
  return [createPrintfCommand(options)];
}

export function printfCommands(options: PrintfCommandsOptions = {}): VirtualShellPlugin {
  const command = createPrintfCommand(options);
  return {
    name: "printf-commands",
    setup(host) {
      if (!options.replace && host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`);
      host.commands.register(command, {replace: options.replace ?? false});
    },
  };
}

export const printfCommand = createPrintfCommand();
