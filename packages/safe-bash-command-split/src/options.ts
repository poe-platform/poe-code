import { utf8ByteLength, bytesFrom } from "safe-bash-byte-engine";
import { shellValueByteLength, type CommandArguments } from "safe-bash-contracts";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
export interface SplitLimits {
  readonly maxInputBytes: number;
  readonly maxOutputBytes: number;
  readonly maxFiles: number;
  readonly maxBufferBytes: number;
  readonly maxChunkBytes: number;
  readonly maxArgumentBytes: number;
  readonly maxSuffixLength: number;
  readonly maxSteps: number;
}

export interface SplitCommandsOptions {
  readonly replace?: boolean;
  readonly limits?: Partial<SplitLimits>;
}

export function settings(options: SplitCommandsOptions): SplitLimits {
  const limits: SplitLimits = {
    maxInputBytes: Infinity, maxOutputBytes: Infinity,
    maxFiles: Infinity, maxBufferBytes: Infinity, maxChunkBytes: Infinity,
    maxArgumentBytes: Infinity, maxSuffixLength: Infinity, maxSteps: Infinity,
    ...options.limits,
  };
  for (const [name, value] of Object.entries(options.limits ?? {})) {
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) throw new RangeError(`Invalid split limit: ${name}`);
  }
  return limits;
}

export interface SplitArguments {
  readonly mode: "lines" | "bytes" | "line-bytes" | "chunks";
  readonly size: bigint;
  readonly chunkMode: "bytes" | "lines" | "round-robin";
  readonly selectedChunk: bigint;
  readonly input: string;
  readonly prefix: string;
  readonly alphabet: string;
  readonly suffixLength: number;
  readonly automatic: boolean;
  readonly numericStart: string;
  readonly additionalSuffix: string;
  readonly separator: number;
  readonly elideEmpty: boolean;
  readonly verbose: boolean;
  readonly filter: string | undefined;
}

function count(text: string, label: string, units = false, zero = false): bigint {
  const match = /^[\t\n\v\f\r ]*\+?([0-9]*)([a-zA-Z]*)$/u.exec(text);
  if (!match || (!match[1] && (!units || !match[2] || text !== match[2]))) throw new PublicDiagnostic(`invalid ${label}: '${text}'`);
  const suffix = match[2]!;
  let multiplier = 1n;
  if (suffix) {
    if (!units) throw new PublicDiagnostic(`invalid ${label}: '${text}'`);
    if (suffix === "b") multiplier = 512n;
    else {
      const unit = /^([kKmMGTPEZYRQ])(?:(i?B))?$/u.exec(suffix);
      if (!unit) throw new PublicDiagnostic(`invalid ${label}: '${text}'`);
      const exponent = "KMGTPEZYRQ".indexOf(unit[1]!.toUpperCase()) + 1;
      multiplier = (unit[2] === "B" ? 1000n : 1024n) ** BigInt(exponent);
    }
  }
  const value = BigInt(match[1] || "1") * multiplier;
  if (value < (zero ? 0n : 1n)) throw new PublicDiagnostic(`invalid ${label}: '${text}'`);
  return value;
}

function number(text: string, label: string, units = false, zero = false): number {
  const value = Number(count(text, label, units, zero));
  if (!Number.isSafeInteger(value)) throw new PublicDiagnostic(`invalid ${label}: '${text}'`);
  return value;
}

export function parseArguments(args: readonly string[], limits: SplitLimits, argumentValues?: CommandArguments): SplitArguments | { readonly information: "help" | "version" } {
  if ((argumentValues
    ? argumentValues.values.reduce((total, value) => total + shellValueByteLength(value), 0)
    : args.reduce((total, argument) => total + utf8ByteLength(argument), 0)) > limits.maxArgumentBytes) {
    throw new PublicDiagnostic("split argument limit exceeded");
  }
  let mode: SplitArguments["mode"] | undefined;
  let size = 1000n;
  let legacyLines: string | undefined;
  let chunkMode: SplitArguments["chunkMode"] = "bytes";
  let selectedChunk = 0n;
  let suffixLength = 0;
  let alphabet = "abcdefghijklmnopqrstuvwxyz";
  let numericStartValue: bigint | undefined;
  let additionalSuffix = "";
  let separator: number | undefined;
  let elideEmpty = false;
  let verbose = false;
  let filter: string | undefined;
  const operands: string[] = [];
  let ended = false;
  const apply = (option: string, value?: string, rawValue?: Uint8Array): void => {
    if (option === "d" || option === "x") {
      alphabet = option === "d" ? "0123456789" : "0123456789abcdef";
      if (value !== undefined) {
        if ([...value].some(digit => !alphabet.includes(digit))) throw new PublicDiagnostic(`invalid start value for numerical suffix: '${value}'`);
        numericStartValue = BigInt(option === "x" ? `0x${value || "0"}` : value || "0");
      }
    } else if (option === "a") suffixLength = number(value!, "suffix length", false, true);
    else if (option === "e") elideEmpty = true;
    else if (option === "u") return;
    else if (option === "verbose") verbose = true;
    else if (option === "filter") filter = value;
    else if (option === "t") {
      const bytes = value === "\\0" ? bytesFrom("\0") : rawValue ?? bytesFrom(value!);
      if (bytes.length !== 1) throw new PublicDiagnostic("separator must be exactly one byte");
      if (separator !== undefined && separator !== bytes[0]) throw new PublicDiagnostic("multiple separator characters specified");
      // GNU split on signed-char targets treats high-bit separators as unset.
      separator = bytes[0]! < 128 ? bytes[0]! : undefined;
    }
    else if (option === "additional-suffix") {
      if (value!.includes("/") || value!.includes("\0")) throw new PublicDiagnostic("invalid additional suffix: contains directory separator or NUL");
      additionalSuffix = value!;
    } else {
      if (mode) throw new PublicDiagnostic("cannot split in more than one way");
      mode = option === "l" ? "lines" : option === "b" ? "bytes" : option === "n" ? "chunks" : "line-bytes";
      if (option === "n") {
        let start = 0;
        while (start < value!.length && " \t\n\v\f\r".includes(value![start]!)) start++;
        const parts = value!.slice(start).split("/");
        if (parts[0] === "l" || parts[0] === "r") chunkMode = parts.shift() === "l" ? "lines" : "round-robin";
        if (parts.length < 1 || parts.length > 2) throw new PublicDiagnostic(`invalid number of chunks: '${value}'`);
        size = count(parts[parts.length - 1]!, "number of chunks");
        if (parts.length === 2) {
          selectedChunk = count(parts[0]!, "chunk number");
          if (selectedChunk > size) throw new PublicDiagnostic(`invalid chunk number: '${value}'`);
        }
        return;
      }
      size = count(value!, option === "l" ? "number of lines" : option === "n" ? "number of chunks" : "number of bytes", option === "b" || option === "C");
    }
  };
  const long: Readonly<Record<string, string>> = {
    filter: "filter", lines: "l", bytes: "b", "line-bytes": "C", "suffix-length": "a",
    "numeric-suffixes": "d", "additional-suffix": "additional-suffix",
    "hex-suffixes": "x", separator: "t", "elide-empty-files": "e", number: "n",
    unbuffered: "u", verbose: "verbose", help: "help", version: "version",
  };
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]!;
    if (ended || argument === "-" || !argument.startsWith("-")) { operands.push(argument); continue; }
    if (argument === "--") { ended = true; continue; }
    if (argument.startsWith("--")) {
      const equals = argument.indexOf("=");
      const name = argument.slice(2, equals < 0 ? undefined : equals);
      const candidates = Object.keys(long).filter(key => key.startsWith(name));
      if (!Object.hasOwn(long, name) && candidates.length > 1) throw new PublicDiagnostic(`option '${argument}' is ambiguous; possibilities: ${candidates.map(key => `'--${key}'`).join(" ")}`);
      const selected = Object.hasOwn(long, name) ? name : candidates[0];
      if (!selected) throw new PublicDiagnostic(`unrecognized option '${argument}'`);
      const option = long[selected]!;
      if ((option === "e" || option === "u" || option === "verbose" || option === "help" || option === "version") && equals >= 0) throw new PublicDiagnostic(`option '--${name}' doesn't allow an argument`);
      if (option === "help" || option === "version") return { information: option };
      const optional = option === "d" || option === "x" || option === "e" || option === "u" || option === "verbose";
      const value = equals < 0 ? (optional ? undefined : args[++index]) : argument.slice(equals + 1);
      if (!optional && value === undefined) throw new PublicDiagnostic(`option '--${name}' requires an argument`);
      apply(option, value, option === "t" ? argumentValues?.bytes(index)?.subarray(equals < 0 ? 0 : equals + 1) : undefined);
    } else {
      let digits = "";
      for (let offset = 1; offset < argument.length; offset++) {
        const option = argument[offset]!;
        if (option >= "0" && option <= "9") {
          digits += option;
          legacyLines = digits;
          continue;
        }
        if (!"lbaCdxetnu".includes(option)) throw new PublicDiagnostic(`invalid option -- '${option}'`);
        if (option === "d" || option === "x" || option === "e" || option === "u") apply(option);
        else {
          const rest = argument.slice(offset + 1);
          const value = rest || args[++index];
          if (value === undefined) throw new PublicDiagnostic(`option requires an argument -- '${option}'`);
          apply(option, value, option === "t" ? argumentValues?.bytes(index)?.subarray(rest ? offset + 1 : 0) : undefined);
          break;
        }
      }
    }
  }
  if (filter !== undefined && selectedChunk) throw new PublicDiagnostic("--filter does not process a chunk extracted to stdout");
  if (legacyLines !== undefined) apply("l", legacyLines);
  if (operands.length > 2) throw new PublicDiagnostic(`extra operand '${operands[2]}'`);
  let requiredSuffixLength = 1;
  if (mode === "chunks") {
    let capacity = BigInt(alphabet.length);
    while (capacity < size) {
      capacity *= BigInt(alphabet.length);
      requiredSuffixLength++;
    }
    if (suffixLength && suffixLength < requiredSuffixLength) {
      throw new PublicDiagnostic(`the suffix length needs to be at least ${requiredSuffixLength}`);
    }
  }
  const numericStart = numericStartValue?.toString(alphabet.length);
  const automatic = suffixLength === 0 && numericStart === undefined && mode !== "chunks";
  suffixLength ||= Math.max(2, requiredSuffixLength);
  if (suffixLength > limits.maxSuffixLength) throw new PublicDiagnostic("split suffix length limit exceeded");
  if (numericStart !== undefined && numericStart.length > suffixLength) throw new PublicDiagnostic("numerical suffix start value is too large for the suffix length");
  if (mode === "line-bytes" && size > limits.maxBufferBytes) throw new PublicDiagnostic("split line-bytes window exceeds buffer limit");
  if (mode === "chunks" && !elideEmpty && !selectedChunk && size > limits.maxFiles) throw new PublicDiagnostic("split file limit exceeded");
  return {
    mode: mode ?? "lines", size, chunkMode, selectedChunk, input: operands[0] ?? "-", prefix: operands[1] ?? "x",
    alphabet,
    suffixLength, automatic,
    numericStart: numericStart ?? "0", additionalSuffix, separator: separator ?? 10, elideEmpty, verbose, filter,
  };
}
