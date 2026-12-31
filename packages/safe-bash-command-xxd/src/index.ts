import { openCommandFile } from "safe-bash-contracts/filesystem-descriptor";
import { openFileOutput, type FileOutput } from "safe-bash-contracts/filesystem-output";
import { readFuseFileStream, resolveFusePath, statFusePath, type FuseFileHandle } from "@poe-code/safe-fs/runtime-core";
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

const version = "xxd 2026-06-16 by Juergen Weigert et al.";
const usage = `Usage:
       xxd [options] [infile [outfile]]
    or
       xxd -r [-s [-]offset] [-c cols] [-ps] [infile [outfile]]
Options:
    -a          toggle autoskip: A single '*' replaces nul-lines. Default off.
    -b          binary digit dump (incompatible with -ps). Default hex.
    -C          capitalize variable names in C include file style (-i).
    -c cols     format <cols> octets per line. Default 16 (-i: 12, -ps: 30).
    -E          show characters in EBCDIC. Default ASCII.
    -e          little-endian dump (incompatible with -ps,-i,-r).
    -g bytes    number of octets per group in normal output. Default 2 (-e: 4).
    -h          print this summary.
    -i          output in C include file style.
    -t          append terminating zero to C include output (-i).
    -l len      stop after <len> octets.
    -n name     set the variable name used in C include output (-i).
    -o off      add <off> to the displayed file position.
    -ps         output in postscript plain hexdump style.
    -r          reverse operation: convert (or patch) hexdump into binary.
    -r -s off   revert with <off> added to file positions found in hexdump.
    -d          show offset in decimal instead of hex.
    -s [+][-]seek  start at <seek> bytes abs. (or +: rel.) infile offset.
    -u          use upper case hex letters.
    -R when     colorize the output; <when> can be 'always', 'auto' or 'never'. Default: 'auto'.
    -v          show version: "${version}".
`;

class UsageError extends PublicDiagnostic {}
class SeekError extends PublicDiagnostic {}
class BackwardsSeekError extends PublicDiagnostic {}
class OutputError extends Error {
  constructor(cause: unknown) { super("output failed", { cause }); }
}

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

export interface XxdLimits {
  readonly maxInputBytes: number;
}

export interface XxdCommandOptions {
  readonly limits?: Partial<XxdLimits>;
  readonly maxInputBytes?: number;
}

export interface XxdCommandsOptions extends XxdCommandOptions {
  readonly replace?: boolean;
}

interface ParsedOptions {
  readonly flags: Set<string>;
  readonly values: Map<string, string[]>;
  readonly operands: string[];
}

function resolveMaxInputBytes(optionsOrLimit: number | XxdCommandOptions | undefined): number {
  if (typeof optionsOrLimit === "number") return optionsOrLimit;
  const maxInputBytes = optionsOrLimit?.limits?.maxInputBytes ?? optionsOrLimit?.maxInputBytes;
  if (maxInputBytes === undefined) return Infinity;
  if (maxInputBytes !== Infinity && (!Number.isSafeInteger(maxInputBytes) || maxInputBytes < 0)) {
    throw new RangeError("maxInputBytes must be a nonnegative safe integer or Infinity");
  }
  return maxInputBytes;
}

function parseOptions(args: readonly string[]): ParsedOptions {
  const flags = new Set<string>();
  const values = new Map<string, string[]>();
  const operands: string[] = [];
  const valueNames: Readonly<Record<string, readonly string[]>> = {
    c: ["cols"], g: ["group"], l: ["len"], s: ["seek", "skip"],
    o: ["offset"], n: ["name"], R: [],
  };
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]!;
    if (argument === "--") {
      operands.push(...args.slice(index + 1));
      break;
    }
    if (argument === "-" || !argument.startsWith("-")) {
      operands.push(...args.slice(index));
      break;
    }
    // xxd uses the first option letter, not clustered POSIX switches.
    const name = argument.slice(argument.startsWith("--") ? 2 : 1);
    const key = name.startsWith("capitalize") ? "C" : name[0]!;
    if (key === "h" || key === "v") {
      flags.add(key);
      break;
    }
    const names = valueNames[key];
    if (names) {
      const value = name.length > 1 && !names.some(prefix => name.startsWith(prefix))
        ? name.slice(1)
        : args[++index];
      if (value === undefined) throw new UsageError(`option requires an argument -- '${key}'`);
      const list = values.get(key);
      if (list) list.push(value);
      else values.set(key, [value]);
    } else if (!"aCEprdubiet".includes(key)) {
      throw new UsageError(`invalid option -- '${key}'`);
    }
    if (key === "a" && flags.has(key)) flags.delete(key);
    else flags.add(key);
  }
  return { flags, values, operands };
}

function requireOperands(operands: readonly string[], minimum = 1, maximum = Infinity): void {
  if (operands.length < minimum) throw new UsageError("missing operand");
  if (operands.length > maximum) throw new UsageError(`extra operand '${operands[maximum]}'`);
}

function validatedOption<Value>(parsed: ParsedOptions, key: string, parse: (text: string) => Value, fallback: Value): Value {
  let result = fallback;
  for (const text of parsed.values.get(key) ?? []) result = parse(text);
  return result;
}

async function output(context: CommandContext, text: string | Uint8Array): Promise<void> {
  try {
    context.signal.throwIfAborted();
    const bytes = typeof text === "string" ? encoder.encode(text) : text;
    const stdout = context.stdout as { isPipeStage?: boolean; writeSync?: (chunk: Uint8Array) => boolean };
    if (!stdout.isPipeStage && typeof stdout.writeSync === "function" && stdout.writeSync(bytes) !== false) {
      return;
    }
    await writeBytes(context.stdout, bytes, context.signal);
  } catch (error) {
    throw new OutputError(error);
  }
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

async function* sources(context: CommandContext, operands: readonly string[], maxInputBytes: number): ByteSource {
  const budget = new ByteInputBudget(maxInputBytes, context.inputBudget);
  let usedStdin = false;
  let emptyChunks = 0;
  for (const operand of operands.length ? operands : ["-"]) {
    budget.assertOpen(context.signal);
    let source: ByteSource;
    if (operand === "-") {
      if (usedStdin) continue;
      usedStdin = true;
      source = context.stdin;
    } else {
      const path = pathOf(context, operand);
      source = readFuseFileStream(context.fs, path, { signal: context.signal, chunkSize: blockSize });
    }
    let slicesSinceYield = 0;
    for await (const chunk of budget.read(source, context.signal)) {
      if (chunk.length === 0 && ++emptyChunks % 64 === 0) {
        await yieldTurn();
        context.signal.throwIfAborted();
      }
      for (let offset = 0; offset < chunk.length; offset += blockSize) {
        if (++slicesSinceYield >= 32) {
          slicesSinceYield = 0;
          await yieldTurn();
        }
        context.signal.throwIfAborted();
        yield chunk.subarray(offset, offset + blockSize);
      }
    }
  }
}

async function* range(source: ByteSource, skip: number, count: number, seekable: boolean): ByteSource {
  if (!skip && !count) return;
  for await (const chunk of source) {
    const skipped = Math.min(skip, chunk.length);
    skip -= skipped;
    const length = Math.min(count, chunk.length - skipped);
    if (length) {
      yield chunk.subarray(skipped, skipped + length);
      count -= length;
    }
    if (!skip && !count) return;
  }
  if (skip && !seekable) throw new SeekError("Sorry, cannot seek.");
}

async function* stdinRange(context: CommandContext, skip: number, count: number, maxInputBytes: number): ByteSource {
  const input = context.stdinInput;
  if (!input) {
    yield* range(sources(context, ["-"], maxInputBytes), skip, count, false);
    return;
  }
  const source = (async function* (): ByteSource {
    let remaining = skip + count;
    let reads = 0;
    while (remaining > 0) {
      context.signal.throwIfAborted();
      const maximum = Math.min(blockSize, remaining);
      const result = input.readAvailable
        ? await input.readAvailable(maximum, context.signal)
        : await input.read(maximum, context.signal);
      context.signal.throwIfAborted();
      if (result.done) break;
      const chunk = result.value;
      if (!(chunk instanceof Uint8Array) || chunk.length > maximum) throw new FsError("EIO", { syscall: "read" });
      remaining -= chunk.length;
      if (chunk.length) yield chunk;
      if (++reads % 32 === 0) await yieldTurn(context.signal);
    }
  })();
  const budget = new ByteInputBudget(maxInputBytes, context.inputBudget);
  yield* range(budget.read(source, context.signal), skip, count, false);
}

async function* fileRange(context: CommandContext, path: string, skip: number, count: number, maxInputBytes: number): ByteSource {
  if (!skip && !count) return;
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
          fh = await fs.openReadRange(resolved.ino, BigInt(skip), count === Infinity ? undefined : BigInt(skip) + BigInt(count), controls);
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
    await fs.getattr(resolved.ino, fh, controls);
    signal.throwIfAborted();
    try {
      const info = await fs.fileInfo?.(resolved.ino, fh, controls);
      positioned ||= info?.seekable === true;
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof FsError) || error.code !== "ENOTSUP") throw error;
    }
    const handle = fh;
    const input = (async function* (): ByteSource {
      let position = positioned ? BigInt(skip) : 0n;
      let remaining = positioned ? count : Infinity;
      let reads = 0;
      while (remaining > 0) {
        signal.throwIfAborted();
        const maximum = Math.min(blockSize, remaining);
        const chunk = await fs.read(resolved.ino, handle, position, maximum, controls);
        signal.throwIfAborted();
        if (!(chunk instanceof Uint8Array) || chunk.length > maximum) throw new FsError("EIO", { syscall: "read" });
        if (!chunk.length) break;
        position += BigInt(chunk.length);
        remaining -= chunk.length;
        yield new Uint8Array(chunk);
        if (++reads % 32 === 0) await yieldTurn(signal);
      }
    })();
    const budget = new ByteInputBudget(maxInputBytes, context.inputBudget);
    yield* range(budget.read(input, signal), positioned ? 0 : skip, count, true);
  } catch (error) {
    failed = true;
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

function numeric(text: string): number {
  let parsed: number;
  if (/^0[xX][0-9a-fA-F]+$/u.test(text)) parsed = Number.parseInt(text.slice(2), 16);
  else if (/^0[0-7]*$/u.test(text)) parsed = Number.parseInt(text, 8);
  else if (/^[1-9][0-9]*$/u.test(text)) parsed = Number(text);
  else throw new UsageError(`invalid number '${text}'`);
  if (!Number.isSafeInteger(parsed)) throw new UsageError(`number out of range '${text}'`);
  return parsed;
}

function addOffset(offset: number, length: number): number {
  const result = offset + length;
  if (!Number.isSafeInteger(result)) throw new PublicDiagnostic("input address exceeds safe integer range");
  return result;
}

const HEX_LOWER = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));
const HEX_UPPER = HEX_LOWER.map(s => s.toUpperCase());
const BIN_TABLE = Array.from({ length: 256 }, (_, i) => i.toString(2).padStart(8, "0"));
const ASCII_CHAR = Array.from({ length: 256 }, (_, i) => (i >= 32 && i <= 126 ? String.fromCharCode(i) : "."));

// xxd's EBCDIC character column, indexed by the original input byte.
const EBCDIC_CHAR = [
  "................", "................", "................", "................",
  " ...........<(+|", "&.........!$*);~", "-/.........,%_>?", ".........`:#@'=\"",
  ".abcdefghi......", ".jklmnopqr^.....", "..stuvwxyz...[..", ".............]..",
  "{ABCDEFGHI......", "}JKLMNOPQR......", "\\.STUVWXYZ......", "0123456789......",
].join("");

function hexDigit(byte: number): number {
  if (byte >= 48 && byte <= 57) return byte - 48;
  if (byte >= 65 && byte <= 70) return byte - 55;
  if (byte >= 97 && byte <= 102) return byte - 87;
  return -1;
}

async function padToAddress(context: CommandContext, start: number, address: number, seekOutput?: (address: number) => void): Promise<void> {
  if (seekOutput) {
    if (address < 0) throw new BackwardsSeekError("Sorry, cannot seek backwards.");
    if (!Number.isSafeInteger(address)) throw new SeekError("Sorry, cannot seek.");
    seekOutput(address);
    return;
  }
  if (!Number.isSafeInteger(address)) throw new PublicDiagnostic("invalid input: cannot seek backwards on output stream");
  if (address < start) throw new BackwardsSeekError("Sorry, cannot seek backwards.");
  while (start < address) {
    const length = Math.min(blockSize, address - start);
    await output(context, new Uint8Array(length));
    start += length;
    await yieldTurn(context.signal);
  }
}

async function reversePlain(context: CommandContext, files: readonly string[], maxInputBytes: number, seek: number, seekOutput?: (address: number) => void): Promise<void> {
  let positioned = false;
  let high = -1;
  let previous = 0;
  let ignoreGarbage = true;
  let skipLine = false;
  for await (const chunk of sources(context, files, maxInputBytes)) {
    const pending: number[] = [];
    for (const byte of chunk) {
      if (skipLine) {
        if (byte === 10) { skipLine = false; ignoreGarbage = true; }
        continue;
      }
      if (byte === 32 || byte === 9 || byte === 10 || byte === 13) continue;
      const beforePrevious = previous;
      previous = high;
      const digit = hexDigit(byte);
      high = digit;
      if (digit < 0 && ignoreGarbage) continue;
      if (!positioned) {
        // Apply the offset on the first hex digit, even without a complete byte.
        await padToAddress(context, 0, seek, seekOutput);
        positioned = true;
      }
      ignoreGarbage = false;
      if (previous >= 0 && digit >= 0) {
        pending.push((previous << 4) | digit);
        high = -1;
      } else if (digit < 0 && previous < 0 && beforePrevious < 0) {
        // Match huntype(): adjacent garbage after decoded data ends the line.
        skipLine = true;
      }
    }
    if (pending.length) await output(context, Uint8Array.from(pending));
  }
}

async function reverseNormal(context: CommandContext, files: readonly string[], columns: number, maxInputBytes: number, seek: number, binary: boolean, seekOutput?: (address: number) => void): Promise<void> {
  let offset = 0;
  let address = 0;
  let count = columns;
  let ignoreGarbage = true;
  let skipLine = false;
  let digit = -1;
  let previous = 0;
  let bits = 0;
  let bitCount = 0;
  const outBuf = new Uint8Array(8192);
  let outUsed = 0;
  const flushOut = async () => {
    if (outUsed > 0) {
      const chunk = outBuf.slice(0, outUsed);
      outUsed = 0;
      await output(context, chunk);
    }
  };
  try {
    for await (const chunk of sources(context, files, maxInputBytes)) {
      for (const byte of chunk) {
        if (byte === 13) continue;
        if (!skipLine) {
          const beforePrevious = previous;
          previous = digit;
          digit = hexDigit(byte);
          if (digit < 0 && ignoreGarbage) continue;
          ignoreGarbage = false;
          if (count >= columns) {
            if (digit < 0) { count = 0; bitCount = 0; bits = 0; }
            else address = addOffset(address * 16, digit);
            continue;
          }
          const target = addOffset(address, seek);
          if (target !== offset) {
            await flushOut();
            await padToAddress(context, offset, target, seekOutput);
            offset = target;
          }
          if (binary && (byte === 48 || byte === 49)) {
            bits = (bits << 1) | (byte - 48);
            bitCount++;
          }
          if (binary ? bitCount === 8 : previous >= 0 && digit >= 0) {
            outBuf[outUsed++] = binary ? bits : (previous << 4) | digit;
            bits = 0;
            bitCount = 0;
            address = addOffset(address, 1);
            offset = addOffset(offset, 1);
            digit = -1;
            if (++count >= columns) skipLine = true;
            if (outUsed === outBuf.length) await flushOut();
          } else if (!binary && digit < 0 && previous < 0 && beforePrevious < 0) {
            skipLine = true;
          }
        }
        if (byte === 10) {
          address = 0;
          count = columns;
          ignoreGarbage = true;
          skipLine = false;
        }
      }
      await flushOut();
    }
  } finally {
    await flushOut();
  }
}

function defineCommand(name: string, handler: CommandHandler): CommandDefinition {
  return {
    name,
    async execute(context): Promise<CommandResult> {
      try {
        context.signal.throwIfAborted();
        return await handler(context);
      } catch (caught) {
        const outputFailure = caught instanceof OutputError;
        const error = outputFailure ? caught.cause : caught;
        context.signal.throwIfAborted();
        if (error instanceof Error && (error.name === "BudgetExceededError" || error.name === "AbortError")) throw error;
        await writeDiagnostic(
          context.stderr,
          `${context.command}: ${publicDiagnosticMessage(error, context.onInternalError)}\n`,
          context.signal,
        );
        if (outputFailure) return { exitCode: 3 };
        if (error instanceof SeekError) return { exitCode: 4 };
        if (error instanceof BackwardsSeekError) return { exitCode: 5 };
        if (error instanceof PublicDiagnostic || error instanceof CommandArgumentIdentityError || error instanceof FsError && error.code === "EFBIG") {
          return { exitCode: 1 };
        }
        return { exitCode: 2 };
      }
    },
  };
}

export function createXxdCommand(optionsOrMaxBytes?: number | XxdCommandOptions): CommandDefinition {
  const maxInputBytes = resolveMaxInputBytes(optionsOrMaxBytes);
  return defineCommand("xxd", async context => {
    const parsed = parseOptions(context.args);
    if (parsed.flags.has("h") || parsed.flags.has("v")) {
      const help = parsed.flags.has("h");
      await writeDiagnostic(context.stderr, help ? usage : `${version}\n`, context.signal);
      return { exitCode: help ? 1 : 0 };
    }
    requireOperands(parsed.operands, 0, 2);
    const colorMode = validatedOption(parsed, "R", text => {
      if (text !== "never" && text !== "auto" && text !== "always") throw new UsageError(`invalid color mode '${text}'`);
      return text;
    }, context.env.NO_COLOR ? "never" : "auto");
    const color = colorMode === "always" || (colorMode === "auto" &&
      (parsed.operands[1] === undefined || parsed.operands[1] === "-") && context.shellPredicates?.terminal(1) === true);
    let fileOutput: FileOutput | undefined;
    try {
    const files = parsed.operands.slice(0, 1);
    const plain = parsed.flags.has("p");
    const reverse = parsed.flags.has("r");
    const binary = parsed.flags.has("b");
    const include = parsed.flags.has("i");
    const littleEndian = parsed.flags.has("e");
    if ((plain && (binary || include || littleEndian)) || (littleEndian && (binary || include))) {
      throw new UsageError("incompatible display modes");
    }
    if (reverse && (include || littleEndian)) throw new UsageError("cannot revert this type of hexdump");
    const columns = validatedOption(
      parsed,
      "c",
      text => {
        const number = numeric(text);
        if (!plain && number === 0) return binary ? 6 : include ? 12 : 16;
        return number;
      },
      plain ? 30 : binary ? 6 : include ? 12 : 16,
    );
    if (!plain && !include && columns > 256) {
      throw new PublicDiagnostic("invalid number of columns (max. 256).");
    }
    const group = validatedOption(
      parsed,
      "g",
      text => {
        const number = numeric(text);
        return number;
      },
      littleEndian ? 4 : binary ? 1 : 2,
    );
    let octets = group;
    if (octets < 1 || octets > columns) octets = columns;
    else if (littleEndian && !Number.isInteger(Math.log2(octets))) {
      throw new UsageError("number of octets per group must be a power of 2 with -e");
    }
    let skip = validatedOption(parsed, "s", text => {
      const relative = text.startsWith("+") ? text.slice(1) : text;
      return relative.startsWith("-") ? -numeric(relative.slice(1)) : numeric(relative);
    }, 0);
    const count = validatedOption(parsed, "l", numeric, Infinity);
    const displacement = validatedOption(parsed, "o", text => {
      const relative = text.startsWith("+") ? text.slice(1) : text;
      return relative.startsWith("-") ? -numeric(relative.slice(1)) : numeric(relative);
    }, 0);
    if (reverse && ["l", "o", "d"].some(flag => parsed.flags.has(flag))) {
      throw new UsageError("reverse does not support seek, length, displacement, or decimal addresses");
    }
      if (!parsed.flags.has("r") && parsed.operands[1] !== undefined && parsed.operands[1] !== "-") {
        try {
          fileOutput = await openFileOutput(context, pathOf(context, parsed.operands[1]), { flag: "w" });
        } catch (error) { throw new OutputError(error); }
        context = { ...context, stdout: fileOutput.sink };
      }
    if (reverse) {
      const outfile = parsed.operands[1];
      let opened;
      try {
        opened = outfile !== undefined && outfile !== "-"
          ? await openCommandFile(context, pathOf(context, outfile), { access: "write", flag: "a", writeOperation: "write" })
          : undefined;
      } catch (error) { throw new OutputError(error); }
      const descriptor = opened;
      let failed = false;
      try {
        let position = 0;
        let seekOutput: ((address: number) => void) | undefined;
        if (descriptor) {
          try {
            if ((await descriptor.fileInfo())?.seekable) seekOutput = address => { position = address; };
          } catch (error) { throw new OutputError(error); }
          context = { ...context, stdout: { async write(bytes) {
            for (let offset = 0; offset < bytes.length;) {
              const count = await descriptor.write(BigInt(position), bytes.subarray(offset));
              if (!Number.isSafeInteger(count) || count <= 0 || count > bytes.length - offset) {
                throw new FsError("EIO", { syscall: "write", message: "invalid descriptor write count" });
              }
              position = addOffset(position, count);
              offset += count;
            }
          } } };
        }
        if (plain) await reversePlain(context, files, maxInputBytes, skip, seekOutput);
        else await reverseNormal(context, files, columns, maxInputBytes, skip, binary, seekOutput);
        return { exitCode: 0 };
      } catch (error) {
        failed = true;
        throw error;
      } finally {
        await descriptor?.release().catch(error => { if (!failed) throw new OutputError(error); });
      }
    }
    const inputFile = files[0] && files[0] !== "-" ? files[0] : undefined;
    const input = inputFile ? undefined : context.stdinInput;
    const relativeSeek = parsed.values.get("s")?.at(-1)?.startsWith("+") === true;
    let stdinSkip = skip;
    if (input?.seek && parsed.flags.has("s") && (!relativeSeek || skip !== 0)) {
      const base = relativeSeek ? BigInt(input.position) : skip < 0 ? input.stat?.size : 0n;
      if (base === undefined) throw new SeekError("Sorry, cannot seek.");
      const target = base + BigInt(skip);
      if (target < 0n || target > BigInt(Number.MAX_SAFE_INTEGER)) throw new SeekError("Sorry, cannot seek.");
      skip = Number(target);
      context.signal.throwIfAborted();
      await input.seek(skip, context.signal);
      context.signal.throwIfAborted();
      stdinSkip = 0;
    } else if (skip < 0) {
      if (!inputFile) throw new UsageError("negative seek requires an input file");
      const size = relativeSeek ? 0n : (await statFusePath(context.fs, pathOf(context, inputFile), { signal: context.signal })).size;
      const target = size + BigInt(skip);
      if (target < 0n || target > BigInt(Number.MAX_SAFE_INTEGER)) throw new SeekError("Sorry, cannot seek.");
      skip = Number(target);
    }
    let offset = addOffset(skip, displacement);
    const source = inputFile
      ? fileRange(context, pathOf(context, inputFile), skip, count, maxInputBytes)
      : stdinRange(context, stdinSkip, count, maxInputBytes);
    let any = false;
    let includeLength = 0;
    let includeRow = "";
    const includeName = parsed.values.get("n")?.at(-1) ?? (files[0] !== "-" ? files[0] : undefined);
    let identifier = "";
    if (includeName !== undefined) {
      for (const code of encoder.encode(includeName)) {
        identifier += (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) ? String.fromCharCode(code) : "_";
      }
      if (identifier[0] && identifier[0] >= "0" && identifier[0] <= "9") identifier = "__" + identifier;
    }
    if (parsed.flags.has("C")) identifier = identifier.toUpperCase();
    const upper = parsed.flags.has("u");
    const colorize = (text: string, byte: number) => {
      const printable = parsed.flags.has("E") ? EBCDIC_CHAR[byte] !== "." || byte === 0x4b : byte >= 32 && byte <= 126;
      const whitespace = parsed.flags.has("E") ? byte === 5 || byte === 37 || byte === 13 : byte === 9 || byte === 10 || byte === 13;
      const code = printable ? 32 : whitespace ? 33 : byte === 0 ? 37 : byte === 255 ? 34 : 31;
      return `\x1b[1;${code}m${text}\x1b[0m`;
    };
    const digits = binary ? BIN_TABLE : upper ? HEX_UPPER : HEX_LOWER;
    const byteTable = color && !plain && !include ? digits.map(colorize) : digits;
    const characters = parsed.flags.has("E") ? Array.from(EBCDIC_CHAR) : ASCII_CHAR;
    const charTable = color ? characters.map(colorize) : characters;
    const decimalAddress = parsed.flags.has("d");
    const width = littleEndian
      ? Math.ceil(columns / octets) * (octets * 2 + 1) - 1
      : columns * (binary ? 8 : 2) + (group ? Math.floor((columns - 1) / group) : 0);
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
    if (include && includeName !== undefined) outBuf = `unsigned char ${identifier}[] = {\n`;
    const rowWidth = plain && !columns ? 4096 : columns;
    let zeroRun = 0;
    let zeroSecond = "", zeroLast = "";
    const finishZeros = (atEnd: boolean) => {
      if (zeroRun >= (atEnd ? 4 : 3)) outBuf += "*\n" + (atEnd ? zeroLast : "");
      else if (zeroRun === 3) outBuf += zeroSecond + zeroLast;
      else if (zeroRun === 2) outBuf += zeroLast;
      zeroRun = 0;
    };
    try {
      for await (const batch of rows(source, rowWidth)) {
        any = true;
        if (!include && !color && !parsed.flags.has("a") && !plain && !littleEndian && !binary
          && columns === 16 && group === 2 && !parsed.flags.has("E") && batch.length % 16 === 0
          && offset >= 0 && offset + batch.length - 16 <= (decimalAddress ? 99_999_999 : 0xffffffff)) {
          for (let start = 0; start < batch.length;) {
            const count = Math.min(batch.length - start, (flushedFirst ? Math.ceil(16384 / 68) : 1) * 16);
            const bytes = new Uint8Array(count / 16 * 68);
            bytes.fill(32);
            for (let index = 0; index < count; index += 16) {
              const rowStart = index / 16 * 68;
              let address = offset + index;
              const radix = decimalAddress ? 10 : 16;
              for (let digit = 7; digit >= 0; digit--) {
                const value = address % radix;
                bytes[rowStart + digit] = value < 10 ? 48 + value : 87 + value;
                address = Math.floor(address / radix);
              }
              bytes[rowStart + 8] = 58;
              for (let j = 0; j < 16; j++) {
                const byte = batch[start + index + j]!;
                const pair = byteTable[byte]!;
                const position = rowStart + 10 + 2 * j + Math.floor(j / 2);
                bytes[position] = pair.charCodeAt(0);
                bytes[position + 1] = pair.charCodeAt(1);
                bytes[rowStart + 51 + j] = byte >= 32 && byte <= 126 ? byte : 46;
              }
              bytes[rowStart + 67] = 10;
            }
            offset = addOffset(offset, count);
            start += count;
            flushedFirst = true;
            await output(context, bytes);
          }
          continue;
        }
        for (let rowStart = 0; rowStart < batch.length; rowStart += rowWidth) {
          const row = batch.subarray(rowStart, Math.min(batch.length, rowStart + rowWidth));
          if (include) {
            if (includeRow) outBuf += includeRow + ",\n";
            const includePrefix = binary ? "0b" : upper ? "0X" : "0x";
            includeRow = "  " + Array.from(row, byte => includePrefix + byteTable[byte]!).join(", ");
            includeLength = addOffset(includeLength, row.length);
            if (!flushedFirst && outBuf || outBuf.length >= 16384) await flushOut();
            continue;
          }
          let data = "";
          let ascii = "";
          if (littleEndian) {
            const cells: string[] = Array(width + 2 + row.length).fill(" ");
            for (let index = 0; index < row.length; index++) {
              const byte = row[index]!;
              // Match xxd's XOR placement, including overlap with the character
              // column when an out-of-range group clamps to an odd row width.
              const position = Math.floor((2 * octets + 1) * (index ^ (octets - 1)) / octets);
              const pair = digits[byte]!;
              cells[position] = color ? colorize(pair[0]!, byte) : pair[0]!;
              cells[position + 1] = color ? colorize(pair[1]!, byte) : pair[1]!;
              cells[width + 2 + index] = charTable[byte]!;
            }
            cells.length = width + 2 + row.length;
            data = cells.join("");
          } else {
            for (let index = 0; index < row.length; index++) {
              if (!plain && group && index && index % group === 0) data += " ";
              const byte = row[index]!;
              data += byteTable[byte]!;
              if (!plain) ascii += charTable[byte]!;
            }
          }
          if (plain) outBuf += data + (columns ? "\n" : "");
          else {
            // Upstream prints negative displacements as unsigned 64-bit addresses.
            const address = (offset < 0 ? BigInt.asUintN(64, BigInt(offset)) : offset)
              .toString(decimalAddress ? 10 : 16).padStart(8, "0");
            // Each colored byte adds an 11-character ANSI prefix/reset pair.
            const formatted = `${address}: ${littleEndian ? data : data.padEnd(width + (color ? row.length * 11 : 0)) + "  " + ascii}\n`;
            if (parsed.flags.has("a") && row.length === columns && row.every(byte => byte === 0)) {
              if (zeroRun === 0) outBuf += formatted;
              if (zeroRun === 1) zeroSecond = formatted;
              zeroRun++;
              zeroLast = formatted;
            } else {
              finishZeros(false);
              outBuf += formatted;
            }
          }
          offset = addOffset(offset, row.length);
          if (!flushedFirst || outBuf.length >= 16384) await flushOut();
        }
        // Publish completed rows before waiting for another input batch.
        await flushOut();
      }
    } catch (error) {
      if (!any) throw error;
      finishZeros(true);
      if (includeRow) outBuf += includeRow + "\n";
      await flushOut();
      throw error;
    }
    finishZeros(true);
    if (include) {
      if (parsed.flags.has("t") && includeLength < count) {
        const zero = binary ? "0b00000000" : upper ? "0X00" : "0x00";
        if (includeLength && includeLength % columns === 0) {
          await writeOut(includeRow + ",\n");
          includeRow = "";
        }
        includeRow += (includeRow ? ", " : "  ") + zero;
      }
      if (includeRow) await writeOut(includeRow + (includeLength ? "\n" : ""));
      if (includeName !== undefined) await writeOut(`};\nunsigned int ${identifier}${parsed.flags.has("C") ? "_LEN" : "_len"} = ${includeLength};\n`);
    }
    if (plain && !columns && any) await writeOut("\n");
    if (outBuf) await output(context, outBuf);
    try { await fileOutput?.finish(); }
    catch (error) { throw new OutputError(error); }
    return { exitCode: 0 };
    } catch (error) {
      await fileOutput?.abort(error).catch(() => undefined);
      throw error;
    }
  });
}

export function createXxdCommands(options: XxdCommandsOptions = {}): readonly CommandDefinition[] {
  return [createXxdCommand(options)];
}

export function xxdCommands(options: XxdCommandsOptions = {}): VirtualShellPlugin {
  const commands = createXxdCommands(options);
  const replace = options.replace ?? false;
  return {
    name: "xxd-commands",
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
