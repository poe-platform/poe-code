import { resolveFusePath, statFusePath, type FuseFileHandle } from "safe-bash-contracts/filesystem";
import { isAbsolutePath, validatePath } from "@poe-code/safe-fs/core";
import {
  CommandArgumentIdentityError,
  FsError,
  readBytes,
  shellValueByteLength,
  writeBytes,
  type ByteSink,
  type ByteSource,
  type CommandContext,
  type CommandDefinition,
  type CommandHandler,
  type CommandResult,
  type InternalErrorHandler,
  type VirtualShellPlugin,
} from "safe-bash-contracts";
import { PublicDiagnostic } from "safe-bash-contracts/public-diagnostic";
import { yieldTurn } from "safe-bash-contracts/yield";

const encoder = new TextEncoder();
const blockSize = 8192;
const controls: Readonly<Record<number, string>> = { 8: "\\b", 9: "\\t", 10: "\\n", 11: "\\v", 12: "\\f", 13: "\\r", 92: "\\\\" };

class UsageError extends PublicDiagnostic {}

function publicDiagnosticMessage(error: unknown, onInternalError?: InternalErrorHandler): string {
  if (error instanceof FsError || error instanceof CommandArgumentIdentityError) return error.message;
  if (error instanceof PublicDiagnostic && !Object.hasOwn(error, "cause")) return error.message;
  const original: unknown = error instanceof PublicDiagnostic ? error.cause : error;
  const detail = error instanceof PublicDiagnostic ? error.message : "internal error";
  try {
    const pending = onInternalError?.(original);
    if (pending !== undefined) void Promise.resolve(pending).catch(() => undefined);
  } catch {
    return detail;
  }
  return detail;
}

function pathOf(context: Pick<CommandContext, "cwd">, path: string): string {
  if (!path) throw new FsError("ENOENT", { path });
  validatePath(path);
  validatePath(context.cwd);
  if (!isAbsolutePath(context.cwd)) throw new FsError("EINVAL", { path: context.cwd, message: "cwd must be absolute" });
  return isAbsolutePath(path) ? path : `${context.cwd.replace(/\/$/u, "")}/${path}`;
}

async function writeDiagnostic(sink: ByteSink, value: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  let chunk = "", bytes = 0, work = 0;
  for (const character of value) {
    signal?.throwIfAborted();
    const point = character.codePointAt(0)!;
    const parts = (point === 9 || point === 10 || (point >= 32 && (point < 127 || point > 159)))
      ? [character]
      : Array.from(encoder.encode(character), byte => controls[byte] ?? (byte >= 32 && byte < 127 ? String.fromCharCode(byte) : `\\${byte.toString(8).padStart(3, "0")}`));
    for (const part of parts) {
      const size = shellValueByteLength(part);
      if (bytes + size > 16_384) {
        await writeBytes(sink, encoder.encode(chunk), signal);
        chunk = ""; bytes = 0;
      }
      chunk += part; bytes += size;
      if (++work % 1024 === 0) await yieldTurn(signal);
    }
  }
  if (bytes) await writeBytes(sink, encoder.encode(chunk), signal);
  signal?.throwIfAborted();
}

export interface OdLimits {
  readonly maxInputBytes: number;
}

export interface OdCommandOptions {
  readonly limits?: Partial<OdLimits>;
  readonly maxInputBytes?: number;
}

export interface OdCommandsOptions extends OdCommandOptions {
  readonly replace?: boolean;
}

interface ParsedOptions {
  readonly flags: Set<string>;
  readonly values: Map<string, string[]>;
  readonly operands: string[];
}

function resolveMaxInputBytes(optionsOrLimit: number | OdCommandOptions | undefined): number {
  if (typeof optionsOrLimit === "number") return optionsOrLimit;
  const maxInputBytes = optionsOrLimit?.limits?.maxInputBytes ?? optionsOrLimit?.maxInputBytes;
  if (maxInputBytes === undefined) return Infinity;
  if (maxInputBytes !== Infinity && (!Number.isSafeInteger(maxInputBytes) || maxInputBytes < 0)) {
    throw new RangeError("maxInputBytes must be a nonnegative safe integer or Infinity");
  }
  return maxInputBytes;
}

function parseOptions(
  args: readonly string[],
  short: string,
  long: Readonly<Record<string, string | false>> = {},
): ParsedOptions {
  const flags = new Set<string>();
  const values = new Map<string, string[]>();
  const operands: string[] = [];
  const specifications = new Map<string, boolean>();
  for (let index = 0; index < short.length; index++) {
    const key = short[index]!;
    specifications.set(key, short[index + 1] === ":");
    if (short[index + 1] === ":") index++;
  }
  let ended = false;
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]!;
    if (ended || argument === "-" || !argument.startsWith("-")) {
      operands.push(argument);
      continue;
    }
    if (argument === "--") {
      ended = true;
      continue;
    }
    if (argument.startsWith("--")) {
      const equals = argument.indexOf("=");
      const name = argument.slice(2, equals < 0 ? undefined : equals);
      const alias = long[name];
      const longValue = typeof alias === "string" && alias.endsWith(":");
      const key = alias === false ? name : longValue ? alias.slice(0, -1) : alias;
      if (!key || (alias !== false && !longValue && !specifications.has(key))) throw new UsageError(`unrecognized option '${argument}'`);
      if (longValue || specifications.get(key)) {
        const value = equals >= 0 ? argument.slice(equals + 1) : args[++index];
        if (value === undefined) throw new UsageError(`option '--${name}' requires an argument`);
        const list = values.get(key);
        if (list) list.push(value);
        else values.set(key, [value]);
      } else if (equals >= 0) throw new UsageError(`option '--${name}' does not take an argument`);
      flags.add(key);
      continue;
    }
    for (let offset = 1; offset < argument.length; offset++) {
      const key = argument[offset]!;
      if (!specifications.has(key)) throw new UsageError(`invalid option -- '${key}'`);
      if (specifications.get(key)) {
        const value = argument.slice(offset + 1) || args[++index];
        if (value === undefined) throw new UsageError(`option requires an argument -- '${key}'`);
        const list = values.get(key);
        if (list) list.push(value);
        else values.set(key, [value]);
        offset = argument.length;
      }
      flags.add(key);
    }
  }
  return { flags, values, operands };
}

function traditionalOffset(operand: string): bigint | undefined {
  let digits = operand.startsWith("+") ? operand.slice(1) : operand;
  const hexadecimal = digits.startsWith("0x") || digits.startsWith("0X");
  const multiplier = !hexadecimal && digits.endsWith("b") ? 512 : 1;
  if (multiplier === 512) digits = digits.slice(0, -1);
  let base = 8;
  if (hexadecimal) {
    base = 16;
    digits = digits.slice(2);
  } else if (digits.endsWith(".")) {
    base = 10;
    digits = digits.slice(0, -1);
  }
  const alphabet = "0123456789abcdef".slice(0, base);
  if (!digits.length || ![...digits.toLowerCase()].every(character => alphabet.includes(character))) return undefined;
  const value = BigInt((base === 16 ? "0x" : base === 8 ? "0o" : "") + digits) * BigInt(multiplier);
  if (value > 0xffffffffffffffffn) throw new UsageError(`number out of range '${operand}'`);
  return value;
}

function validatedOption<Value>(parsed: ParsedOptions, key: string, parse: (text: string) => Value, fallback: Value): Value {
  let result = fallback;
  for (const text of parsed.values.get(key) ?? []) result = parse(text);
  return result;
}

function output(context: CommandContext, text: string | Uint8Array): Promise<void> {
  context.signal.throwIfAborted();
  const bytes = typeof text === "string" ? encoder.encode(text) : text;
  const stdout = context.stdout as { isPipeStage?: boolean; writeSync?: (chunk: Uint8Array) => boolean };
  if (!stdout.isPipeStage && typeof stdout.writeSync === "function" && stdout.writeSync(bytes) !== false) {
    return Promise.resolve();
  }
  return writeBytes(context.stdout, bytes, context.signal);
}

class ByteInputBudget {
  #bytes = 0;
  #failure: FsError | undefined;

  constructor(readonly maxInputBytes: number, readonly inputBudget: CommandContext["inputBudget"]) {}

  assertOpen(signal: AbortSignal): void {
    signal.throwIfAborted();
    if (this.#failure) throw this.#failure;
  }

  async *read(source: ByteSource, signal: AbortSignal): ByteSource {
    this.assertOpen(signal);
    for await (const chunk of readBytes(source, signal)) {
      this.assertOpen(signal);
      if (chunk.byteLength > this.maxInputBytes - this.#bytes) {
        this.#failure = new FsError("EFBIG", { message: "byte command input limit exceeded" });
        throw this.#failure;
      }
      this.#bytes += chunk.byteLength;
      this.inputBudget?.check(this.#bytes);
      yield chunk;
      this.assertOpen(signal);
    }
  }
}

interface InputRange {
  opened: boolean;
  readFailed: boolean;
  skip: bigint;
  count: bigint | undefined;
}

async function* fileSource(context: CommandContext, path: string, range: InputRange): ByteSource {
  const { fs, signal } = context;
  const controls = { signal };
  const resolved = await resolveFusePath(fs, path, controls);
  let fh: FuseFileHandle | undefined;
  let failed = false;
  try {
    let positioned = false;
    if (resolved.attr.type === "file") {
      if (fs.openReadRange) {
        signal.throwIfAborted();
        try {
          fh = await fs.openReadRange(resolved.ino, range.skip,
            range.count === undefined ? undefined : range.skip + range.count, controls);
          positioned = true;
        } catch (error) {
          signal.throwIfAborted();
          if (!(error instanceof FsError) || error.code !== "ENOTSUP") throw error;
        }
      }
      if (fh === undefined && fs.openSnapshot) {
        signal.throwIfAborted();
        try { fh = await fs.openSnapshot(resolved.ino, controls); }
        catch (error) {
          signal.throwIfAborted();
          if (!(error instanceof FsError) || error.code !== "ENOTSUP") throw error;
        }
      }
    }
    signal.throwIfAborted();
    if (fh === undefined) fh = await fs.open(resolved.ino, {
      access: "read", ...(resolved.attr.type === "character" ? { special: "character" } : {}), ...controls,
    });
    signal.throwIfAborted();
    range.opened = true;
    const attr = await fs.getattr(resolved.ino, fh, controls);
    signal.throwIfAborted();
    try {
      const info = await fs.fileInfo?.(resolved.ino, fh, controls);
      positioned ||= attr.type === "file" && info?.seekable === true;
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof FsError) || error.code !== "ENOTSUP") throw error;
    }
    signal.throwIfAborted();
    let position = 0n;
    if (positioned) {
      // Use the acquired handle's size, including for entirely skipped operands.
      position = range.skip < attr.size ? range.skip : attr.size;
      range.skip -= position;
      if (position === attr.size || range.count === 0n) return;
    }
    while (range.skip || range.count !== 0n) {
      signal.throwIfAborted();
      const maximum = positioned && range.count !== undefined && range.count < BigInt(blockSize) ? Number(range.count) : blockSize;
      const chunk = await fs.read(resolved.ino, fh, position, maximum, controls);
      signal.throwIfAborted();
      if (!(chunk instanceof Uint8Array) || chunk.length > maximum) throw new FsError("EIO", { syscall: "read" });
      if (!chunk.length) break;
      position += BigInt(chunk.length);
      yield new Uint8Array(chunk);
    }
  } catch (error) {
    failed = true;
    if (fh !== undefined) range.readFailed = true;
    throw error;
  } finally {
    try {
      if (fh !== undefined) await fs.release(resolved.ino, fh).catch(error => {
        if (!failed) { failed = true; throw error; }
      });
    } finally {
      await resolved.forget().catch(error => { if (!failed) throw error; });
    }
  }
}

async function* sources(context: CommandContext, operands: readonly string[], maxInputBytes: number, onFileError: (error: FsError) => Promise<void>, range: InputRange): ByteSource {
  if (!range.skip && range.count === 0n) return;
  const budget = new ByteInputBudget(maxInputBytes, context.inputBudget);
  let usedStdin = false;
  let emptyChunks = 0;
  for (const operand of operands.length ? operands : ["-"]) {
    budget.assertOpen(context.signal);
    try {
      let source: ByteSource;
      if (operand === "-") {
        if (usedStdin) continue;
        usedStdin = true;
        range.opened = true;
        source = context.stdin;
      } else {
        source = fileSource(context, pathOf(context, operand), range);
      }
      let slicesSinceYield = 0;
      for await (const chunk of budget.read(source, context.signal)) {
        if (chunk.length === 0 && ++emptyChunks % 64 === 0) {
          await yieldTurn(context.signal);
        }
        for (let offset = 0; offset < chunk.length; offset += blockSize) {
          if (++slicesSinceYield >= 32) {
            slicesSinceYield = 0;
            await yieldTurn(context.signal);
          }
          context.signal.throwIfAborted();
          const slice = chunk.subarray(offset, offset + blockSize);
          const skipped = range.skip < BigInt(slice.length) ? Number(range.skip) : slice.length;
          range.skip -= BigInt(skipped);
          const length = range.count !== undefined && range.count < BigInt(slice.length - skipped) ? Number(range.count) : slice.length - skipped;
          if (length) {
            if (range.count !== undefined) range.count -= BigInt(length);
            yield slice.subarray(skipped, skipped + length);
          }
          if (!range.skip && range.count === 0n) return;
        }
      }
    } catch (error) {
      context.signal.throwIfAborted();
      if (operand === "-" || !(error instanceof FsError) || !["ENOENT", "EACCES", "EISDIR", "ENOTDIR", "EIO"].includes(error.code)) throw error;
      await onFileError(error);
    }
    if (!range.skip && range.count === 0n) return;
  }
  if (range.skip) throw new PublicDiagnostic("cannot skip past end of input");
}

async function* rows(source: ByteSource, width: number): ByteSource {
  const row = new Uint8Array(width);
  let used = 0;
  for await (const chunk of source) {
    let offset = 0;
    if (used > 0) {
      const length = Math.min(width - used, chunk.length);
      row.set(chunk.subarray(0, length), used);
      offset += length;
      used += length;
      if (used === width) {
        yield row.slice();
        used = 0;
      }
    }
    const available = chunk.length - offset;
    if (available >= width) {
      const fullBytes = available - (available % width);
      yield chunk.subarray(offset, offset + fullBytes);
      offset += fullBytes;
    }
    if (offset < chunk.length) {
      const rem = chunk.length - offset;
      row.set(chunk.subarray(offset), 0);
      used = rem;
    }
  }
  if (used) yield row.slice(0, used);
}

function numeric(text: string, suffixes = false): bigint {
  let numberText = text.trimStart();
  if (numberText.startsWith("+")) numberText = numberText.slice(1);
  let base = 10;
  if (numberText.startsWith("0x") || numberText.startsWith("0X")) {
    base = 16;
    numberText = numberText.slice(2);
  } else if (numberText.startsWith("0")) base = 8;
  const alphabet = "0123456789abcdef".slice(0, base);
  let end = 0;
  while (end < numberText.length && alphabet.includes(numberText[end]!.toLowerCase())) end++;
  const suffix = numberText.slice(end);
  let multiplier = 1n;
  if (suffix && suffixes) {
    if (suffix === "b") multiplier = 512n;
    else {
      const power = "KMGTPEZYRQ".indexOf(suffix[0]!.toUpperCase()) + 1;
      const tail = suffix.slice(1);
      if (!power || !["", "B", "iB"].includes(tail) ||
          (suffix[0] !== suffix[0]!.toUpperCase() && suffix[0] !== "k" && suffix !== "m")) {
        throw new UsageError(`invalid number '${text}'`);
      }
      multiplier = (tail === "B" ? 1000n : 1024n) ** BigInt(power);
    }
  } else if (suffix) throw new UsageError(`invalid number '${text}'`);
  if (!end && (!suffix || base !== 10)) throw new UsageError(`invalid number '${text}'`);
  const digits = numberText.slice(0, end);
  const parsed = (end ? BigInt((base === 16 ? "0x" : base === 8 ? "0o" : "") + digits) : 1n) * multiplier;
  if (parsed > 0xffffffffffffffffn) throw new UsageError(`number out of range '${text}'`);
  return parsed;
}

const OD_OPTIONS = [
  "-A, --address-radix=RADIX",
  "-j, --skip-bytes=NUM",
  "-N, --read-bytes=NUM",
  "-t, --format=TYPE, --type=TYPE",
  "-w, --width=NUM",
  "--endian=ORDER",
  "-v, --output-duplicates",
  "--traditional",
];

async function handleOdGnuInfo(context: CommandContext, arg: string): Promise<CommandResult> {
  const text =
    arg === "--version"
      ? "od (safe-bash virtual implementation)\n"
      : `Usage: od [OPTION]... [FILE]...\nPrint input bytes in selected numeric formats.\n\nCommon supported options (additional behavior is documented in the package):\n${OD_OPTIONS.map(option => `  ${option.split(", ").map(spelling => (spelling.startsWith("--") ? spelling : spelling.replace("=", " "))).join(", ")}`).join("\n")}\n  --help     display this help and exit\n  --version  display implementation information and exit\n\nThis is the safe-bash virtual implementation; filesystem operations require backend capabilities.\n`;
  await writeBytes(context.stdout, encoder.encode(text), context.signal);
  return { exitCode: 0 };
}

interface Format {
  readonly kind: string;
  readonly size: number;
  readonly printable?: boolean;
}

function formats(text: string): Format[] {
  const result: Format[] = [];
  const sizeMap: Record<string, number> = { C: 1, S: 2, I: 4, L: 8, F: 4, D: 8 };
  for (let offset = 0; offset < text.length; ) {
    const kind = text[offset++]!;
    let size = 1;
    if (kind !== "a" && kind !== "c") {
      if (!"doux".includes(kind) && kind !== "f") {
        throw new UsageError(`unsupported type '${text}': use a, c, f4/f8 or d/o/u/x with size 1, 2, 4, or 8`);
      }
      const next = text[offset];
      if (next !== undefined && ((next >= "0" && next <= "9") || (kind === "f" ? "FD" : "CSIL").includes(next))) {
        size = sizeMap[next] ?? Number(next);
        offset++;
      } else {
        size = kind === "f" ? 8 : 4;
      }
      if (!(kind === "f" ? [4, 8] : [1, 2, 4, 8]).includes(size)) {
        throw new UsageError(`unsupported type '${text}': use a, c, f4/f8 or d/o/u/x with size 1, 2, 4, or 8`);
      }
    }
    let printable = false;
    if (text[offset] === "z") {
      printable = true;
      offset++;
    }
    result.push({ kind, size, ...(printable ? { printable: true } : {}) });
  }
  if (!result.length) throw new UsageError("empty output type");
  return result;
}

function roundedExponential(value: number, precision: number): string {
  const text = value.toExponential(precision - 1);
  const [mantissa, power] = text.split("e");
  const places = precision - Number(power) - 1;
  // Scaling by a power of two is exact. Check integrality before introducing
  // the factor of five, so a nearby value cannot be mistaken for a decimal tie.
  const binary = Math.abs(value) * 2 ** (places + 1);
  const divisor = places < 0 ? 5 ** -places : 1;
  if (Number.isSafeInteger(binary) && binary % divisor === 0) {
    // For fractional places, 5 ** places is 1 modulo 4; avoid multiplying
    // beyond safe integer precision. One means the lower neighbor is even.
    const remainder = (binary / divisor) % 4;
    if (remainder === 1) {
      return `${mantissa!.slice(0, -1)}${Number(mantissa!.at(-1)) - 1}e${power}`;
    }
  }
  return text;
}

function floating(value: number, size: number, negative: boolean): string {
  if (Number.isNaN(value)) return negative ? "-nan" : "nan";
  if (!Number.isFinite(value)) return value < 0 ? "-inf" : "inf";
  if (Object.is(value, -0)) return "-0";
  const minimumNormal = size === 4 ? 2 ** -126 : 2 ** -1022;
  let precision = Math.abs(value) < minimumNormal ? 1 : size === 4 ? 6 : 15;
  const maximum = size === 4 ? 9 : 17;
  let exponential: string;
  while (true) {
    exponential = roundedExponential(value, precision);
    const parsed = Number(exponential);
    if (precision === maximum || Object.is(size === 4 ? Math.fround(parsed) : parsed, value)) break;
    precision++;
  }
  // Keep the selected precision: a shortest conversion can change GNU %g's digits.
  const [mantissa, power] = exponential.split("e");
  const exponent = Number(power);
  let text = mantissa!;
  if (exponent >= -4 && exponent < precision) {
    const digits = text.replace(/[-.]/g, "");
    const point = exponent + 1;
    text = (value < 0 ? "-" : "") + (point <= 0
      ? `0.${"0".repeat(-point)}${digits}`
      : digits.slice(0, point) + (point < digits.length ? `.${digits.slice(point)}` : ""));
  }
  if (text.includes(".")) text = text.replace(/\.?0+$/, "");
  if (exponent < -4 || exponent >= precision) {
    return `${text}e${exponent < 0 ? "-" : "+"}${String(Math.abs(exponent)).padStart(2, "0")}`;
  }
  return text;
}

const OD_ESCAPES: Record<number, string> = { 0: "\\0", 7: "\\a", 8: "\\b", 9: "\\t", 10: "\\n", 11: "\\v", 12: "\\f", 13: "\\r" };
const OD_NAMES = [
  "nul",
  "soh",
  "stx",
  "etx",
  "eot",
  "enq",
  "ack",
  "bel",
  "bs",
  "ht",
  "nl",
  "vt",
  "ff",
  "cr",
  "so",
  "si",
  "dle",
  "dc1",
  "dc2",
  "dc3",
  "dc4",
  "nak",
  "syn",
  "etb",
  "can",
  "em",
  "sub",
  "esc",
  "fs",
  "gs",
  "rs",
  "us",
  "sp",
];
const OD_HEX1_TABLE = Array.from({ length: 256 }, (_, i) => " " + i.toString(16).padStart(2, "0"));
const OD_OCT1_TABLE = Array.from({ length: 256 }, (_, i) => " " + i.toString(8).padStart(3, "0"));

function fieldWidth(format: Format): number {
  const bits = format.size * 8;
  switch (format.kind) {
    case "a": case "c": return 3;
    case "f": return format.size === 4 ? 15 : 24;
    case "o": return Math.ceil(bits / 3);
    case "x": return bits / 4;
    case "d": return (1n << BigInt(bits - 1)).toString().length + 1;
    default: return ((1n << BigInt(bits)) - 1n).toString().length;
  }
}

function formatRow(row: Uint8Array, format: Format, bigEndian: boolean, rowWidth: number, charsPerByte: number): string {
  let text = "";
  const escapes = OD_ESCAPES;
  const names = OD_NAMES;
  const width = fieldWidth(format);
  for (let offset = 0; offset < row.length; offset += format.size) {
    const columnWidth = Math.ceil((offset + format.size) * charsPerByte) - Math.ceil(offset * charsPerByte);
    text += " ".repeat(columnWidth - width - 1);
    if (format.size === 1 && (format.kind === "x" || format.kind === "o")) {
      text += (format.kind === "x" ? OD_HEX1_TABLE : OD_OCT1_TABLE)[row[offset]!]!;
      continue;
    }
    if (format.kind === "a") {
      const byte = row[offset]! & 127;
      text += ` ${(names[byte] ?? (byte === 127 ? "del" : String.fromCharCode(byte))).padStart(3)}`;
      continue;
    }
    if (format.kind === "f") {
      const bytes = new Uint8Array(format.size);
      bytes.set(row.subarray(offset, offset + format.size));
      const view = new DataView(bytes.buffer);
      const value = format.size === 4 ? view.getFloat32(0, !bigEndian) : view.getFloat64(0, !bigEndian);
      const negative = (bytes[bigEndian ? 0 : format.size - 1]! & 0x80) !== 0;
      text += ` ${floating(value, format.size, negative).padStart(format.size === 4 ? 15 : 24)}`;
      continue;
    }
    if (format.kind === "c") {
      const byte = row[offset]!;
      const character = escapes[byte] ?? (byte >= 32 && byte <= 126 ? String.fromCharCode(byte) : byte.toString(8).padStart(3, "0"));
      text += ` ${character.padStart(3)}`;
      continue;
    }
    const bits = format.size * 8;
    const base = format.kind === "o" ? 8 : format.kind === "x" ? 16 : 10;
    let value: string;
    if (format.size <= 4) {
      let number = 0;
      for (let index = 0; index < format.size; index++) {
        const position = bigEndian ? index : format.size - index - 1;
        number = number * 256 + (row[offset + position] ?? 0);
      }
      if (format.kind === "d" && number >= 2 ** (bits - 1)) number -= 2 ** bits;
      value = number.toString(base);
    } else {
      let number = 0n;
      for (let index = 0; index < format.size; index++) {
        const byte = row[offset + index] ?? 0;
        const shift = bigEndian ? format.size - index - 1 : index;
        number |= BigInt(byte) << BigInt(shift * 8);
      }
      if (format.kind === "d" && number >= 1n << BigInt(bits - 1)) number -= 1n << BigInt(bits);
      value = number.toString(base);
    }
    text += ` ${value.padStart(width, base === 10 ? " " : "0")}`;
  }
  if (format.printable) {
    let ascii = "";
    for (const byte of row) ascii += byte >= 32 && byte <= 126 ? String.fromCharCode(byte) : ".";
    text = text.padEnd(Math.ceil(rowWidth * charsPerByte)) + `  >${ascii}<`;
  }
  return text;
}

function defineOdCommand(handler: CommandHandler): CommandDefinition {
  return {
    name: "od",
    async execute(context): Promise<CommandResult> {
      try {
        context.signal.throwIfAborted();
        return await handler(context);
      } catch (error) {
        context.signal.throwIfAborted();
        if (error instanceof Error && (error.name === "BudgetExceededError" || error.name === "AbortError")) throw error;
        await writeDiagnostic(
          context.stderr,
          `${context.command}: ${publicDiagnosticMessage(error, context.onInternalError)}\n`,
          context.signal,
        );
        return { exitCode: error instanceof UsageError ? 2 : 1 };
      }
    },
  };
}

export function createOdCommand(optionsOrMaxBytes?: number | OdCommandOptions): CommandDefinition {
  const maxInputBytes = resolveMaxInputBytes(optionsOrMaxBytes);
  return defineOdCommand(async context => {
    let exitCode = 0;
    const onFileError = async (error: FsError) => {
      exitCode = 1;
      await writeDiagnostic(context.stderr, `${context.command}: ${error.message}\n`, context.signal);
    };
    const aliases: Record<string, string> = {
      a: "a",
      b: "o1",
      B: "o2",
      c: "c",
      d: "u2",
      D: "u4",
      e: "f8",
      f: "f4",
      F: "f8",
      h: "x2",
      i: "d4",
      I: "d8",
      l: "d8",
      L: "d8",
      o: "o2",
      O: "o4",
      s: "d2",
      x: "x2",
      X: "x4",
    };
    const longOptions = {
      "address-radix": "A",
      "skip-bytes": "j",
      "read-bytes": "N",
      format: "t",
      type: "t",
      width: "w",
      endian: "endian:",
      "output-duplicates": "v",
      strings: "S",
      traditional: false,
    } as const;
    const shortOptions = "vA:j:N:t:w:S:";
    const rewritten: string[] = [];
    let ended = false;
    let traditional = true;
    for (let index = 0; index < context.args.length; index++) {
      let argument = context.args[index]!;
      if (ended || argument === "-" || !argument.startsWith("-")) {
        rewritten.push(argument);
        continue;
      }
      if (argument === "--") {
        ended = true;
        rewritten.push(argument);
        continue;
      }
      if (argument.startsWith("--")) {
        if (argument === "--help" || argument === "--version") {
          parseOptions(rewritten, shortOptions, longOptions);
          return handleOdGnuInfo(context, argument);
        }
        traditional = false;
        const equals = argument.indexOf("=");
        const name = argument.slice(2, equals < 0 ? undefined : equals);
        if (name && !Object.hasOwn(longOptions, name)) {
          const matches = Object.keys(longOptions).filter(option => option.startsWith(name));
          if (matches.length > 1) throw new UsageError(`option '${argument}' is ambiguous`);
          if (matches.length === 1) argument = `--${matches[0]}${equals < 0 ? "" : argument.slice(equals)}`;
        }
        if (argument === "--strings") {
          rewritten.push("-S3");
          continue;
        }
        if (argument === "--width") {
          rewritten.push("-w32");
          continue;
        }
        rewritten.push(argument);
        if (!argument.includes("=") && ["--address-radix", "--skip-bytes", "--read-bytes", "--format", "--type", "--endian"].includes(argument)) {
          const parameter = context.args[++index];
          if (parameter === undefined) throw new UsageError(`option '${argument}' requires an argument`);
          rewritten.push(parameter);
        }
        continue;
      }
      for (let offset = 1; offset < argument.length; offset++) {
        const flag = argument[offset]!;
        if ("AjNtvwS".includes(flag)) traditional = false;
        if (
          flag === "e" &&
          (argument.slice(offset + 1) === "big" ||
            argument.slice(offset + 1) === "little" ||
            context.args[index + 1] === "big" ||
            context.args[index + 1] === "little")
        ) {
          throw new UsageError("use --endian=little or --endian=big; -e is unsupported");
        }
        if (flag === "w") {
          const parameter = argument.slice(offset + 1);
          rewritten.push(`-w${parameter || "32"}`);
          break;
        }
        if (aliases[flag]) rewritten.push(`-t${aliases[flag]}`);
        else if ("AjNtS".includes(flag)) {
          const parameter = argument.slice(offset + 1) || context.args[++index];
          if (parameter === undefined) throw new UsageError(`option '-${flag}' requires an argument`);
          rewritten.push(`-${flag}`, parameter);
          break;
        } else rewritten.push(`-${flag}`);
      }
    }
    const parsed = parseOptions(rewritten, shortOptions, longOptions);
    if (parsed.values.has("S") && parsed.values.has("t")) {
      throw new UsageError("no type may be specified when dumping strings");
    }
    const radix = validatedOption(
      parsed,
      "A",
      text => {
        if (!["d", "o", "x", "n"].includes(text)) throw new UsageError("address radix must be d, o, x, or n");
        return text;
      },
      "o",
    );
    const endian = validatedOption(
      parsed,
      "endian",
      text => {
        if (text !== "little" && text !== "big") throw new UsageError("endian must be little or big");
        return text;
      },
      "little",
    );
    const selected = (parsed.values.get("t") ?? ["o2"]).flatMap(formats);
    const requestedWidth = validatedOption(
      parsed,
      "w",
      text => {
        const number = numeric(text);
        if (number > BigInt(Number.MAX_SAFE_INTEGER)) throw new UsageError(`number out of range '${text}'`);
        if (number < 1) throw new UsageError("width must be positive");
        return Number(number);
      },
      16,
    );
    // Supported item sizes are powers of two, so the largest is their LCM.
    const alignment = selected.reduce((size, format) => Math.max(size, format.size), 1);
    const width = requestedWidth % alignment === 0 ? requestedWidth : alignment;
    if (width !== requestedWidth) {
      await writeDiagnostic(context.stderr, `${context.command}: warning: invalid width ${requestedWidth}; using ${width} instead\n`, context.signal);
    }
    let skip = validatedOption(parsed, "j", text => numeric(text, true), 0n);
    let label: bigint | undefined;
    const lastOperand = parsed.operands.at(-1);
    const forceTraditional = parsed.flags.has("traditional");
    if (
      (traditional || forceTraditional) && parsed.operands.length <= (forceTraditional ? 3 : 2) && lastOperand &&
      (lastOperand.startsWith("+") || parsed.operands.length === 2 || forceTraditional)
    ) {
      const trailingOffset = traditionalOffset(lastOperand);
      if (trailingOffset !== undefined) {
        const precedingOffset = forceTraditional && parsed.operands.length >= 2
          ? traditionalOffset(parsed.operands.at(-2)!) : undefined;
        if (precedingOffset !== undefined) {
          skip = precedingOffset;
          label = trailingOffset;
          parsed.operands.splice(-2);
        } else if (parsed.operands.length <= 2) {
          skip = trailingOffset;
          parsed.operands.pop();
        }
      }
    }
    const count = validatedOption(parsed, "N", text => numeric(text, true), undefined);
    if (count === 0n && skip === 0n && parsed.operands[0] && parsed.operands[0] !== "-") {
      await statFusePath(context.fs, pathOf(context, parsed.operands[0]), { signal: context.signal });
    }
    const charsPerByte = selected.reduce((width, format) => Math.max(width, (fieldWidth(format) + 1) / format.size), 0);
    const minimumStringLength = validatedOption(parsed, "S", text => numeric(text, true), 3n);
    const range: InputRange = { skip, count, opened: count === 0n && skip === 0n, readFailed: false };
    let offset = skip;
    let previous: Uint8Array | undefined;
    let suppressed = false;
    const address = (): string => {
      if (radix === "n") return label === undefined ? "" : `(${offset.toString(8).padStart(7, "0")})`;
      const base = radix === "o" ? 8 : radix === "x" ? 16 : 10;
      const padding = radix === "x" ? 6 : 7;
      const actual = offset.toString(base).padStart(padding, "0");
      return label === undefined ? actual : `${actual} (${(label + offset - skip).toString(base).padStart(padding, "0")})`;
    };
    if (parsed.values.has("S")) {
      let text = "";
      let length = 0;
      let start = "";
      for await (const chunk of sources(context, parsed.operands, maxInputBytes, onFileError, range)) {
        for (const byte of chunk) {
          if (!length) start = address();
          if (byte >= 32 && byte <= 126) {
            text += String.fromCharCode(byte);
            length++;
          } else {
            if (byte === 0 && length >= minimumStringLength) await output(context, `${start ? start + " " : ""}${text}\n`);
            text = "";
            length = 0;
          }
          offset += 1n;
        }
      }
      if (range.count === 0n && length > 0 && length >= minimumStringLength) {
        await output(context, `${start ? start + " " : ""}${text}\n`);
      }
      return { exitCode };
    }
    const verbose = parsed.flags.has("v");
    const isBigEndian = endian === "big";
    let outBuf = "";
    let flushedFirst = false;
    const flushOut = async () => {
      if (outBuf) {
        flushedFirst = true;
        const chunk = outBuf;
        outBuf = "";
        await output(context, chunk);
      }
    };
    const writeOut = async (text: string) => {
      outBuf += text;
      if (!flushedFirst || outBuf.length >= 16384) await flushOut();
    };
    try {
      for await (const batch of rows(sources(context, parsed.operands, maxInputBytes, onFileError, range), width)) {
        for (let rowStart = 0; rowStart < batch.length; rowStart += width) {
          const row = batch.subarray(rowStart, Math.min(batch.length, rowStart + width));
          let same = false;
          if (!verbose && previous !== undefined && previous.length === row.length) {
            same = true;
            for (let i = 0; i < row.length; i++) {
              if (previous[i] !== row[i]) {
                same = false;
                break;
              }
            }
          }
          if (same) {
            if (!suppressed) outBuf += "*\n";
            suppressed = true;
          } else {
            const addr = address();
            const pad = selected.length > 1 ? " ".repeat(addr.length) : "";
            for (let index = 0; index < selected.length; index++) {
              const prefix = index === 0 ? addr : pad;
              outBuf += `${prefix}${formatRow(row, selected[index]!, isBigEndian, width, charsPerByte)}\n`;
            }
            if (previous === undefined || previous.length !== row.length) previous = new Uint8Array(row);
            else previous.set(row);
            suppressed = false;
          }
          offset += BigInt(row.length);
          if (!flushedFirst && outBuf || outBuf.length >= 16384) await flushOut();
        }
        // Publish completed rows before waiting for another input batch.
        await flushOut();
      }
    } finally {
      await flushOut();
    }
    if (range.opened && (!range.readFailed || offset !== 0n) && (radix !== "n" || label !== undefined)) await writeOut(`${address()}\n`);
    if (outBuf) await output(context, outBuf);
    return { exitCode };
  });
}

export function createOdCommands(options: OdCommandsOptions = {}): readonly CommandDefinition[] {
  return [createOdCommand(options)];
}

export function odCommands(options: OdCommandsOptions = {}): VirtualShellPlugin {
  const commands = createOdCommands(options);
  const replace = options.replace ?? false;
  return {
    name: "od-commands",
    setup(host) {
      if (!replace) {
        for (const command of commands) {
          if (host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`);
        }
      }
      for (const command of commands) host.commands.register(command, { replace });
    },
  };
}
