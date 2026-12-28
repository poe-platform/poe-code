import { compareByteArrays, decodeBytes, encodeBytes } from "safe-bash-io-engine/byte-encoding";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { writeBytes, createBufferedOutput, type ByteSource, type CommandContext, type CommandDefinition } from "safe-bash-contracts";
import { assertInputRequirements, define, diagnostic, encoder, integer, options, pathOf, UsageError, value } from "safe-bash-io-engine/internal";
import { assertCommandRequirements } from "safe-bash-contracts/command-requirements";
import { textOutputRequirements } from "safe-bash-io-engine/portable-requirements";
import { runYieldCheckpoint } from "safe-bash-contracts/yield";
import { openFileOutput } from "safe-bash-contracts/filesystem-output";
import { SortWork } from "./work.js";
import { SortRecord, SortStorage, readRecords } from "./records.js";
import { SortRuns } from "./runs.js";
import { packedSort } from "./packed.js";
import { mergeRecords } from "./merge.js";
import { resolveSortLimits, type SortCommandsOptions } from "./options.js";
import { randomSortHash } from "./random.js";
import { inputNames } from "./input-names.js";
import { sortFileError, sortInput } from "./io.js";
import { compareLargeKeys, annotateRecord } from "./record-compare.js";

function assertSortLocales(env: Readonly<Record<string, string>>): void {
  for (const category of ["LC_COLLATE", "LC_CTYPE", "LC_NUMERIC", "LC_TIME"]) {
    const locale = env.LC_ALL || env[category] || env.LANG || "C";
    if (!["C", "POSIX", "C.UTF-8", "C.utf8", "C.UTF8", "C.utf-8"].includes(locale)) {
      throw new UsageError(`unsupported ${category} locale '${locale}'; use LC_ALL=C`);
    }
  }
}

async function resolveAfterCheckpoint(checkpoint: Promise<void>, value: number): Promise<number> {
  await checkpoint;
  return value;
}

async function compareSortBytesLargeAsync(left: Uint8Array, right: Uint8Array, length: number, work: SortWork): Promise<number> {
  for (let offset = 0; offset < length; offset += 1024) {
    const end = Math.min(offset + 1024, length);
    const checkpoint = work.charge(2 * (end - offset));
    if (checkpoint) await checkpoint;
    const compared = compareByteArrays(left.subarray(offset, end), right.subarray(offset, end));
    if (compared) return compared;
  }
  return left.length - right.length;
}

function compareSortBytes(left: Uint8Array, right: Uint8Array, work: SortWork): number | Promise<number> {
  const length = Math.min(left.length, right.length);
  if (length <= 1024) {
    const checkpoint = work.charge(2 * length);
    let order = 0;
    for (let i = 0; i < length; i++) {
      const diff = left[i]! - right[i]!;
      if (diff !== 0) { order = diff; break; }
    }
    if (order === 0) order = left.length - right.length;
    return checkpoint ? resolveAfterCheckpoint(checkpoint, order) : order;
  }
  return compareSortBytesLargeAsync(left, right, length, work);
}

async function foldSortBytes(bytes: Uint8Array, work: SortWork): Promise<Uint8Array> {
  const folded = new Uint8Array(bytes.length);
  for (let offset = 0; offset < bytes.length; offset += 1024) {
    const end = Math.min(offset + 1024, bytes.length);
    await work.charge(end - offset);
    for (let index = offset; index < end; index++) {
      const byte = bytes[index]!;
      folded[index] = byte >= 97 && byte <= 122 ? byte - 32 : byte;
    }
  }
  return folded;
}

interface NumericValue { whole: string; fraction: string; negative: boolean; suffixRank: number }
const cachedSmallNumericValues: (NumericValue | undefined)[] = new Array(1000);
const ZERO_NUMERIC_VALUE: NumericValue = { whole: "0", fraction: "", negative: false, suffixRank: 0 };

function asciiSlice(bytes: Uint8Array, start: number, end: number): string {
  const len = end - start;
  if (len <= 0) return "";
  if (len === 1) return String.fromCharCode(bytes[start]!);
  if (len === 2) return String.fromCharCode(bytes[start]!, bytes[start + 1]!);
  if (len === 3) return String.fromCharCode(bytes[start]!, bytes[start + 1]!, bytes[start + 2]!);
  if (len === 4) return String.fromCharCode(bytes[start]!, bytes[start + 1]!, bytes[start + 2]!, bytes[start + 3]!);
  let out = "";
  for (let i = start; i < end; i++) out += String.fromCharCode(bytes[i]!);
  return out;
}

function parseNumericSync(bytes: Uint8Array, human = false): NumericValue {
  return parseNumericRangeSync(bytes, 0, bytes.length, human);
}

function parseNumericRangeSync(bytes: Uint8Array, startOffset: number, endOffset: number, human = false): NumericValue {
  const len = endOffset;
  let i = startOffset;
  while (i < len && (bytes[i] === 32 || bytes[i] === 9 || bytes[i] === 10)) i++;
  let neg = false;
  if (i < len && bytes[i] === 45) { neg = true; i++; }
  let wholeStart = i;
  while (wholeStart < len && bytes[wholeStart] === 48) wholeStart++;
  let wholeEnd = wholeStart;
  while (wholeEnd < len && bytes[wholeEnd]! >= 48 && bytes[wholeEnd]! <= 57) wholeEnd++;
  i = wholeEnd;
  let fracStart = 0;
  let fracEnd = 0;
  if (i < len && bytes[i] === 46) {
    i++;
    fracStart = i;
    while (i < len && bytes[i]! >= 48 && bytes[i]! <= 57) i++;
    fracEnd = i;
    while (fracEnd > fracStart && bytes[fracEnd - 1] === 48) fracEnd--;
  }
  const wholeLen = wholeEnd - wholeStart;
  if (fracEnd === fracStart && (!human || (bytes[i] === undefined))) {
    if (wholeLen === 0) return ZERO_NUMERIC_VALUE;
    if (!neg && wholeLen <= 3) {
      let num = bytes[wholeStart]! - 48;
      if (wholeLen >= 2) num = num * 10 + (bytes[wholeStart + 1]! - 48);
      if (wholeLen === 3) num = num * 10 + (bytes[wholeStart + 2]! - 48);
      return (cachedSmallNumericValues[num] ??= { whole: String(num), fraction: "", negative: false, suffixRank: 0 });
    }
  }
  const whole = wholeEnd > wholeStart ? asciiSlice(bytes, wholeStart, wholeEnd) : "0";
  const fraction = fracEnd > fracStart ? asciiSlice(bytes, fracStart, fracEnd) : "";
  const nonzero = whole !== "0" || fraction !== "";
  const suffix = bytes[i];
  const suffixRank = human && nonzero ? "KMGTPEZYRQ".indexOf(String.fromCharCode(suffix === 107 ? 75 : suffix ?? 0)) + 1 : 0;
  return { whole, fraction, negative: neg && nonzero, suffixRank };
}

function parseNumeric(bytes: Uint8Array, work: SortWork, human = false): NumericValue | Promise<NumericValue> {
  const checkpoint = work.charge(bytes.length);
  return checkpoint ? checkpoint.then(() => parseNumericSync(bytes, human)) : parseNumericSync(bytes, human);
}

async function compareNumericValuesLargeAsync(first: NumericValue, second: NumericValue, work: SortWork): Promise<number> {
  let compared = 0;
  for (let offset = 0; offset < first.whole.length && !compared; offset += 1024) {
    const end = Math.min(offset + 1024, first.whole.length);
    const checkpoint = work.charge(2 * (end - offset));
    if (checkpoint) await checkpoint;
    const firstWhole = first.whole.slice(offset, end);
    const secondWhole = second.whole.slice(offset, end);
    compared = firstWhole < secondWhole ? -1 : firstWhole > secondWhole ? 1 : 0;
  }
  if (!compared) {
    const width = Math.max(first.fraction.length, second.fraction.length);
    for (let offset = 0; offset < width && !compared; offset += 1024) {
      const end = Math.min(offset + 1024, width);
      const checkpoint = work.charge(2 * (end - offset));
      if (checkpoint) await checkpoint;
      const firstFraction = first.fraction.slice(offset, end).padEnd(end - offset, "0");
      const secondFraction = second.fraction.slice(offset, end).padEnd(end - offset, "0");
      compared = firstFraction < secondFraction ? -1 : firstFraction > secondFraction ? 1 : 0;
    }
  }
  return first.negative ? -compared : compared;
}

function compareNumericValues(first: NumericValue, second: NumericValue, work: SortWork): number | Promise<number> {
  if (first.negative !== second.negative) return first.negative ? -1 : 1;
  let compared = first.suffixRank - second.suffixRank;
  if (!compared) compared = first.whole.length - second.whole.length;
  if (compared) return first.negative ? -compared : compared;
  if (first.whole.length <= 1024 && Math.max(first.fraction.length, second.fraction.length) <= 1024) {
    let charge = 2 * first.whole.length;
    compared = first.whole < second.whole ? -1 : first.whole > second.whole ? 1 : 0;
    if (!compared) {
      const width = Math.max(first.fraction.length, second.fraction.length);
      if (width > 0) {
        charge += 2 * width;
        const firstFraction = first.fraction.padEnd(width, "0");
        const secondFraction = second.fraction.padEnd(width, "0");
        compared = firstFraction < secondFraction ? -1 : firstFraction > secondFraction ? 1 : 0;
      }
    }
    const result = first.negative ? -compared : compared;
    const checkpoint = charge > 0 ? work.charge(charge) : undefined;
    return checkpoint ? resolveAfterCheckpoint(checkpoint, result) : result;
  }
  return compareNumericValuesLargeAsync(first, second, work);
}

export interface SortKey { start: number; startCharacter: number; startBlanks: boolean; endBlanks: boolean; end?: number; endCharacter?: number; flags: Set<string> }

function sortKey(specification: string): SortKey {
  let offset = 0;
  const position = (minimum: number) => {
    const begin = offset;
    while (specification[offset] !== undefined && "0123456789".includes(specification[offset]!)) offset++;
    if (offset === begin) throw new UsageError(`invalid key '${specification}'`);
    const raw = specification.slice(begin, offset);
    // Every representable record ends before this saturated position.
    const position = Math.min(Number(raw), Number.MAX_SAFE_INTEGER);
    if (position < minimum) throw new UsageError(`invalid number '${raw}'`);
    return position;
  };
  const flags = new Set<string>();
  const endpoint = (minimumCharacter: number) => {
    const field = position(1);
    let character: number | undefined;
    let blanks = false;
    if (specification[offset] === ".") { offset++; character = position(minimumCharacter); }
    while (specification[offset] !== undefined && "bdfghiMnrRV".includes(specification[offset]!)) {
      const flag = specification[offset++]!;
      flags.add(flag);
      if (flag === "b") blanks = true;
    }
    return { field, character, blanks };
  };
  const start = endpoint(1);
  let end: ReturnType<typeof endpoint> | undefined;
  if (specification[offset] === ",") { offset++; end = endpoint(0); }
  if (offset !== specification.length) throw new UsageError(`invalid key '${specification}'`);
  return {
    start: start.field, startCharacter: start.character ?? 1,
    startBlanks: start.blanks, endBlanks: end?.blanks ?? false,
    ...(end === undefined ? {} : { end: end.field }),
    ...(end?.character === undefined || end.character === 0 ? {} : { endCharacter: end.character }), flags,
  };
}

async function filterSortBytes(bytes: Uint8Array, dictionary: boolean, work: SortWork): Promise<Uint8Array> {
  const filtered = new Uint8Array(bytes.length);
  let size = 0;
  for (let index = 0; index < bytes.length; index++) {
    const checkpoint = work.charge();
    if (checkpoint) await checkpoint;
    const byte = bytes[index]!;
    if (dictionary ? byte === 9 || byte === 10 || byte === 32 || byte >= 48 && byte <= 57 || byte >= 65 && byte <= 90 || byte >= 97 && byte <= 122 : byte >= 32 && byte <= 126) filtered[size++] = byte;
  }
  return filtered.subarray(0, size);
}

async function monthValue(bytes: Uint8Array, work: SortWork): Promise<number> {
  let offset = 0;
  while (bytes[offset] === 9 || bytes[offset] === 32 || bytes[offset] === 10) {
    const checkpoint = work.charge();
    if (checkpoint) await checkpoint;
    offset++;
  }
  const name = decodeBytes(encodeBytes(bytes.subarray(offset, offset + 3)), "latin1").toUpperCase();
  return ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"].indexOf(name) + 1;
}

function versionOrder(byte: number | undefined): number {
  if (byte === 126) return -1;
  if (byte === undefined || byte >= 48 && byte <= 57) return 0;
  return byte >= 65 && byte <= 90 || byte >= 97 && byte <= 122 ? byte : byte + 256;
}

async function compareVersionParts(left: Uint8Array, right: Uint8Array, work: SortWork): Promise<number> {
  let first = 0, second = 0;
  const digit = (byte: number | undefined) => byte !== undefined && byte >= 48 && byte <= 57;
  while (first < left.length || second < right.length) {
    while (first < left.length && !digit(left[first]) || second < right.length && !digit(right[second])) {
      const checkpoint = work.charge(2);
      if (checkpoint) await checkpoint;
      const result = versionOrder(left[first]) - versionOrder(right[second]);
      if (result) return result;
      if (first < left.length) first++;
      if (second < right.length) second++;
    }
    while (left[first] === 48) { await work.charge(); first++; }
    while (right[second] === 48) { await work.charge(); second++; }
    let difference = 0;
    while (digit(left[first]) && digit(right[second])) {
      const checkpoint = work.charge(2);
      if (checkpoint) await checkpoint;
      difference ||= left[first]! - right[second]!;
      first++; second++;
    }
    if (digit(left[first])) return 1;
    if (digit(right[second])) return -1;
    if (difference) return difference;
  }
  return 0;
}

async function versionPrefix(bytes: Uint8Array, work: SortWork): Promise<Uint8Array> {
  let match = bytes.length;
  let readAlpha = false;
  for (let index = bytes[0] === 46 ? 1 : 0; index < bytes.length; index++) {
    const checkpoint = work.charge();
    if (checkpoint) await checkpoint;
    const byte = bytes[index]!;
    const alpha = byte === 126 || byte >= 65 && byte <= 90 || byte >= 97 && byte <= 122;
    if (readAlpha) {
      readAlpha = false;
      if (!alpha) match = bytes.length;
    }
    if (byte === 46) {
      readAlpha = true;
      if (match === bytes.length) match = index;
    } else if (!(alpha || byte >= 48 && byte <= 57)) {
      match = bytes.length;
    }
  }
  return bytes.subarray(0, readAlpha ? bytes.length : match);
}

async function compareVersions(left: Uint8Array, right: Uint8Array, work: SortWork): Promise<number> {
  const special = (bytes: Uint8Array) => !bytes.length ? 0 : bytes[0] !== 46 ? 4 : bytes.length === 1 ? 1 : bytes.length === 2 && bytes[1] === 46 ? 2 : 3;
  const result = special(left) - special(right);
  if (result) return result;
  return await compareVersionParts(await versionPrefix(left, work), await versionPrefix(right, work), work) || await compareVersionParts(left, right, work);
}

const SORT_LONG_OPTIONS = Object.freeze({
  "human-numeric-sort": "h",
  "numeric-sort": "n",
  "general-numeric-sort": "g",
  "month-sort": "M",
  "version-sort": "V",
  "random-sort": "R",
  "random-source": "random-source:",
  "files0-from": "files0-from:",
  parallel: "parallel:",
  debug: false,
  "dictionary-order": "d",
  "ignore-nonprinting": "i",
  merge: "m",
  sort: "mode:",
  "buffer-size": "S",
  "temporary-directory": "T",
  "compress-program": "compress-program:",
  "max-input-bytes": "max-input-bytes:",
  "max-records": "max-records:",
  "batch-size": "batch-size:",
  reverse: "r",
  "ignore-case": "f",
  "ignore-leading-blanks": "b",
  unique: "u",
  stable: "s",
  "zero-terminated": "z",
  "field-separator": "t",
  key: "k",
  output: "o",
  check: "check::",
});
const SORT_MODE_FLAGS: Readonly<Record<string, string>> = Object.freeze({
  numeric: "n",
  "general-numeric": "g",
  "human-numeric": "h",
  month: "M",
  version: "V",
  random: "R",
});

function legacyPosition(argument: string): { field: number; character: number; flags: string } | undefined {
  let offset = 1;
  while (argument[offset] !== undefined && "0123456789".includes(argument[offset]!)) offset++;
  if (offset === 1) return;
  const field = argument.slice(1, offset);
  let character = "0";
  if (argument[offset] === ".") {
    const begin = ++offset;
    while (argument[offset] !== undefined && "0123456789".includes(argument[offset]!)) offset++;
    if (offset === begin) return;
    character = argument.slice(begin, offset);
  }
  const flags = argument.slice(offset);
  if ([...flags].some(flag => !"bdfghiMnrRV".includes(flag))) return;
  return { field: integer(field), character: integer(character), flags };
}

function legacySortArguments(args: readonly string[]): string[] {
  const translated: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]!;
    if (argument === "--") {
      translated.push(...args.slice(index));
      break;
    }
    const start = argument.startsWith("+") ? legacyPosition(argument) : undefined;
    if (start) {
      const next = args[index + 1];
      const end = next?.startsWith("-") ? legacyPosition(next) : undefined;
      let key = `${start.field + 1}.${start.character + 1}${start.flags}`;
      if (end) {
        index++;
        // Old end positions exclude the character; -k end positions include it.
        if (end.character > 0) key += `,${end.field + 1}.${end.character}${end.flags}`;
        else key += `,${Math.max(1, end.field)}${end.flags}`;
      }
      translated.push(`-k${key}`);
      continue;
    }
    translated.push(argument);
    // Preserve option values, including +POS filenames and -- used as a value.
    let takesValue = false;
    if (argument.startsWith("--") && !argument.includes("=")) {
      const names = Object.keys(SORT_LONG_OPTIONS) as (keyof typeof SORT_LONG_OPTIONS)[];
      const name = names.find(name => name === argument.slice(2))
        ?? names.find(name => name.startsWith(argument.slice(2)));
      const alias = name === undefined ? undefined : SORT_LONG_OPTIONS[name];
      takesValue = typeof alias === "string" && !alias.endsWith("::") && (alias.endsWith(":") || "tkoST".includes(alias));
    } else if (argument.startsWith("-") && !argument.startsWith("--")) {
      for (let offset = 1; offset < argument.length; offset++) {
        if ("tkoST".includes(argument[offset]!)) {
          takesValue = offset === argument.length - 1;
          break;
        }
      }
    }
    if (takesValue && index + 1 < args.length) translated.push(args[++index]!);
  }
  return translated;
}

/** Only resident records reach this scanner; the caller charges the bounded scan. */
function keyBytes(line: Uint8Array, key: SortKey, separator: number | undefined, blanks: boolean): Uint8Array {
  let first: { start: number; end: number } | undefined, last: typeof first;
  let number = 0, offset = 0;
  const finalField = Math.max(key.start, key.end ?? key.start);
  const visit = (start: number, end: number): void => {
    number++;
    if (number === key.start) first = { start, end };
    if (number === key.end) last = { start, end };
  };
  if (separator !== undefined) {
    let start = 0;
    while (offset <= line.length && number < finalField) {
      if (offset === line.length || line[offset] === separator) { visit(start, offset); start = offset + 1; }
      offset++;
    }
  } else {
    while (offset < line.length && number < finalField) {
      const start = offset;
      while (offset < line.length && (line[offset] === 32 || line[offset] === 9 || line[offset] === 10)) offset++;
      while (offset < line.length && line[offset] !== 32 && line[offset] !== 9 && line[offset] !== 10) offset++;
      visit(start, offset);
    }
  }
  const fieldStart = (field: typeof first, skipBlanks: boolean): number => {
    let offset = field?.start ?? line.length;
    if (skipBlanks) while (offset < (field?.end ?? line.length) && (line[offset] === 32 || line[offset] === 9 || line[offset] === 10)) offset++;
    return offset;
  };
  const inheritBlanks = key.flags.size === 0 && blanks;
  const start = fieldStart(first, key.startBlanks || inheritBlanks) + key.startCharacter - 1;
  // Explicit character positions can extend beyond a field, up to the record boundary.
  const end = key.end === undefined || last === undefined ? line.length
    : key.endCharacter === undefined ? last.end : Math.min(line.length, fieldStart(last, key.endBlanks || inheritBlanks) + key.endCharacter);
  return line.subarray(Math.min(start, line.length), Math.max(start, end));
}

const recordSeparators = { 0: Uint8Array.of(0), 10: Uint8Array.of(10) };

async function emitRecords(context: CommandContext, records: ByteSource, destination?: string, incremental = false): Promise<void> {
  if (destination === undefined) {
    const buffered = createBufferedOutput(context.stdout, context.signal);
    for await (const bytes of records) {
      await buffered.write(bytes);
      if (incremental) await buffered.flush();
    }
    await buffered.flush();
    return;
  }
  assertCommandRequirements(context, textOutputRequirements, ["output"]);
  const destinationOutput = await openFileOutput(context, pathOf(context, destination), { flag: "w" })
    .catch(error => { throw sortFileError(context, error, destination, "open failed"); });
  let pending: Uint8Array[] = [];
  let size = 0;
  const flush = async (): Promise<void> => {
    destinationOutput.signal.throwIfAborted();
    if (!pending.length) return;
    const batch = pending;
    pending = [];
    size = 0;
    await destinationOutput.writeRecords(batch)
      .catch(error => { throw sortFileError(context, error, destination, "write failed"); });
  };
  try {
    for await (const bytes of records) {
      destinationOutput.signal.throwIfAborted();
      if (incremental) await destinationOutput.sink.write(bytes)
        .catch(error => { throw sortFileError(context, error, destination, "write failed"); });
      else {
        // Keep each record fragment and delimiter intact for quota admission.
        if (size + bytes.length > 16_384) await flush();
        pending.push(bytes.slice());
        size += bytes.length;
        if (size === 16_384) await flush();
      }
    }
    await flush();
    await destinationOutput.finish()
      .catch(error => { throw sortFileError(context, error, destination, "close failed"); });
  } catch (error) {
    // Preserve the emitted prefix on a producer failure; failed or cancelled sinks cannot flush again.
    await flush().catch(() => {});
    await destinationOutput.abort(error)
      .catch(error => { throw sortFileError(context, error, destination, "close failed"); });
    throw error;
  }
}

async function executeSort(context: CommandContext, settings: SortCommandsOptions): Promise<{ exitCode: number }> {
  const checks = new Set<string>();
  const args = context.env._POSIX2_VERSION === "199209" ? legacySortArguments(context.args) : context.args;
  const parsed = options(args, "hngMRVdimrfbuszt:k:o:cCS:T:", SORT_LONG_OPTIONS,
    false, undefined, undefined, (key, mode) => {
      if (key !== "check") return;
      const matches = mode === undefined ? ["diagnose-first"]
        : ["quiet", "silent", "diagnose-first"].filter(name => name.startsWith(mode));
      if (matches.length !== 1) throw new UsageError(`invalid argument '${mode}' for '--check'`);
      checks.add(matches[0] === "diagnose-first" ? "c" : "C");
    });
  for (const flag of checks) parsed.flags.add(flag);
  if (value(parsed, "compress-program") !== undefined) throw new UsageError("--compress-program is not supported by random-access spill storage");
  if (parsed.flags.has("c") && parsed.flags.has("C")) throw new UsageError("options '-cC' are incompatible");
  const checking = parsed.flags.has("c") || parsed.flags.has("C");
  const debug = parsed.flags.has("debug");
  const destination = value(parsed, "o");
  if (checking && destination !== undefined) throw new UsageError(`options '-${parsed.flags.has("C") ? "C" : "c"}o' are incompatible`);
  if (parsed.values.get("o")?.some(name => name !== destination)) throw new UsageError("multiple output files specified");
  if (debug && (checking || destination !== undefined)) throw new UsageError(`options '-${checking ? parsed.flags.has("C") ? "C" : "c" : "o"} --debug' are incompatible`);
  const parallel = value(parsed, "parallel");
  if (parallel !== undefined) integer(parallel, 1);
  const filesFrom = value(parsed, "files0-from");
  if (filesFrom !== undefined && parsed.operands.length) throw new UsageError(`extra operand '${parsed.operands[0]}': file operands cannot be combined with --files0-from`);
  if (checking && parsed.operands.length > 1) throw new UsageError(`extra operand '${parsed.operands[1]}' not allowed with -${parsed.flags.has("C") ? "C" : "c"}`);
  for (const mode of parsed.values.get("mode") ?? []) {
    const flag = Object.hasOwn(SORT_MODE_FLAGS, mode) ? SORT_MODE_FLAGS[mode] : undefined;
    if (flag === undefined) throw new UsageError(`invalid sort argument '${mode}'`);
    parsed.flags.add(flag);
  }
  assertSortLocales(context.env);
  await assertInputRequirements(context, parsed.operands);
  if (!checking && value(parsed, "o") !== undefined) assertCommandRequirements(context, textOutputRequirements, ["output"]);
  const rawSeparator = value(parsed, "t");
  if (rawSeparator === "") throw new UsageError("empty tab");
  const separatorText = rawSeparator === "\\0" ? "\0" : rawSeparator;
  if (separatorText !== undefined && encoder.encode(separatorText).length !== 1) throw new UsageError("field separator must be one byte");
  const separator = separatorText === undefined ? undefined : encoder.encode(separatorText)[0];
  const keys = (parsed.values.get("k") ?? []).map(sortKey);
  for (const key of keys.length ? keys : [undefined]) {
    const flags = key?.flags.size ? key.flags : parsed.flags;
    const modes = ["g", "h", "M", "n", "R", "V"].filter(flag => flags.has(flag));
    const nontextual = ["g", "h", "M", "n"].some(flag => flags.has(flag));
    if (modes.length > 1 || nontextual && (flags.has("d") || flags.has("i"))) {
      const incompatible = ["d", "g", "h", "i", "M", "n", ...(modes.length > 1 ? ["R", "V"] : [])].filter(flag => flags.has(flag));
      throw new UsageError(`options '-${incompatible.join("")}' are incompatible`);
    }
  }
  const limits = resolveSortLimits(settings.limits, parsed);
  const simple = !keys.length && !["b", "f", "h", "n", "g", "M", "R", "V", "d", "i"].some(flag => parsed.flags.has(flag));
  const numericKey = keys.length === 1 ? keys[0] : undefined;
  const numericFlags = numericKey?.flags.size ? numericKey.flags : parsed.flags;
  const numeric = keys.length <= 1 && numericFlags.has("n") && !numericFlags.has("f");
  const generalNumeric = parsed.flags.has("g") || keys.some(key => key.flags.has("g"));
  let randomSeed = 0;
  const direction = parsed.flags.has("r") ? -1 : 1;
  const work = new SortWork(context.signal);
  if (parsed.flags.has("R") || keys.some(key => key.flags.has("R"))) {
    const randomSource = value(parsed, "random-source");
    if (randomSource === undefined) randomSeed = Math.floor(Math.random() * 0x100000000);
    else {
      // GNU reads a 128-bit seed. Bound consumption even for endless sources.
      const seed = new Uint8Array(16);
      let used = 0;
      const name = randomSource;
      await assertInputRequirements(context, [name]);
      for await (const chunk of sortInput(context, name, "open failed")) {
        const length = Math.min(chunk.length, seed.length - used);
        seed.set(chunk.subarray(0, length), used);
        used += length;
        if (used === seed.length) break;
      }
      if (used < seed.length) throw new UsageError(`'${randomSource}': end of file`);
      randomSeed = await randomSortHash([seed], 0, work);
    }
  }
  if (debug) {
    await diagnostic(context, new PublicDiagnostic("text ordering performed using simple byte comparison"));
    for (const [index, key] of keys.entries()) {
      const flags = key.flags.size ? key.flags : parsed.flags;
      const inheritBlanks = !key.flags.size && parsed.flags.has("b");
      const startBlanks = key.startBlanks || inheritBlanks;
      const endBlanks = key.endBlanks || inheritBlanks;
      const implicitSkip = ["n", "g", "h", "M"].some(flag => flags.has(flag));
      // A bounded offset in the first field intentionally counts from the line.
      const lineOffset = key.end === 1 && key.endCharacter !== undefined;
      if (key.end !== undefined && key.end < key.start) await diagnostic(context, new PublicDiagnostic(`key ${index + 1} has zero width and will be ignored`));
      else if (separator === undefined && !lineOffset
        && ((!startBlanks && (!implicitSkip || key.startCharacter > 1))
          || (!endBlanks && key.endCharacter !== undefined))) {
        await diagnostic(context, new PublicDiagnostic(`leading blanks are significant in key ${index + 1}; consider also specifying 'b'`));
      }
    }
    if ((keys.length ? keys.map(key => key.flags.size ? key.flags : parsed.flags) : [parsed.flags]).some(flags => ["n", "g", "h"].some(flag => flags.has(flag)))) {
      await diagnostic(context, new PublicDiagnostic("note numbers use '.' as a decimal point in this locale"));
    }
  }
  const keyBytesCompare = async (left: Uint8Array, right: Uint8Array): Promise<number> => {
        await work.charge();
        for (const key of keys.length ? keys : [undefined]) {
          await work.charge();
          const flags = key?.flags.size ? key.flags : parsed.flags;
          // Field scans and both optional blank trims stay within resident records.
          if (key) await work.charge(3 * (left.length + right.length));
          let first = key ? keyBytes(left, key, separator, flags.has("b")) : left;
          let second = key ? keyBytes(right, key, separator, flags.has("b")) : right;
          if (!key && flags.has("b")) {
            const trim = async (bytes: Uint8Array) => {
              let offset = 0;
              while (bytes[offset] === 9 || bytes[offset] === 32 || bytes[offset] === 10) {
                if (++offset % 1024 === 0) await work.charge(1024);
              }
              await work.charge(offset % 1024);
              return bytes.subarray(offset);
            };
            first = await trim(first); second = await trim(second);
          }
          if (flags.has("f")) { first = await foldSortBytes(first, work); second = await foldSortBytes(second, work); }
          if (flags.has("d") || flags.has("i")) { first = await filterSortBytes(first, flags.has("d"), work); second = await filterSortBytes(second, flags.has("d"), work); }
          let result: number;
          if (flags.has("R")) {
            result = await randomSortHash([first], randomSeed, work) - await randomSortHash([second], randomSeed, work)
              || await compareSortBytes(first, second, work);
          } else if (flags.has("M")) result = await monthValue(first, work) - await monthValue(second, work);
          else if (flags.has("V")) result = await compareVersions(first, second, work);
          else result = flags.has("n") || flags.has("h") ? await compareNumericValues(await parseNumeric(first, work, flags.has("h")), await parseNumeric(second, work, flags.has("h")), work) : await compareSortBytes(first, second, work);
          if (flags.has("r")) result = -result;
          if (result) return result;
        }
        return 0;
      };
  const resources = new SortStorage(context, limits, work, (parsed.values.get("T") ?? []).map(directory => pathOf(context, directory)));
  const active = resources.context;
  const delimiter = parsed.flags.has("z") ? 0 : 10;
  const operands = parsed.operands.length ? parsed.operands : ["-"];
  const names = filesFrom === undefined ? operands : inputNames(active, filesFrom, work);
  const keyCompareAsync = async (left: SortRecord, right: SortRecord): Promise<number> => {
    active.signal.throwIfAborted();
    if (simple) return (await compareRecordBytes(left, right, work)) * direction;
    if (generalNumeric || left.length > resources.recordBytes || right.length > resources.recordBytes) {
      return compareLargeKeys(left, right, keys, parsed.flags, separator, work, resources, randomSeed);
    }
    return keyBytesCompare(await left.materialize(), await right.materialize());
  };
  const keyCompare = (left: SortRecord, right: SortRecord): number | Promise<number> => {
    if (!numeric || !left.bytes || !right.bytes || left.length > resources.recordBytes || right.length > resources.recordBytes) {
      return keyCompareAsync(left, right);
    }
    active.signal.throwIfAborted();
    // Numeric parsing already ignores leading blanks. Charge both bounded scans
    // together and only suspend when a real work checkpoint is due.
    const checkpoint = work.charge(2 + (numericKey ? 4 : 1) * (left.length + right.length));
    const compareNumeric = () => {
      const first = numericKey ? keyBytes(left.bytes!, numericKey, separator, numericFlags.has("b")) : left.bytes!;
      const second = numericKey ? keyBytes(right.bytes!, numericKey, separator, numericFlags.has("b")) : right.bytes!;
      const result = compareNumericValues(parseNumericSync(first), parseNumericSync(second), work);
      const numericDirection = numericFlags.has("r") ? -1 : 1;
      return typeof result === "number" ? result * numericDirection : result.then(order => order * numericDirection);
    };
    return checkpoint ? checkpoint.then(compareNumeric) : compareNumeric();
  };
  const finishCompare = (result: number, left: SortRecord, right: SortRecord): number | Promise<number> => {
    if (result || simple || parsed.flags.has("s") || parsed.flags.has("u")) return result;
    const order = left.bytes && right.bytes
      ? compareSortBytes(left.bytes, right.bytes, work) : compareRecordBytes(left, right, work);
    return typeof order === "number" ? order * direction : order.then(value => value * direction);
  };
  const compare = (left: SortRecord, right: SortRecord): number | Promise<number> => {
    const result = keyCompare(left, right);
    return typeof result === "number" ? finishCompare(result, left, right) : result.then(order => finishCompare(order, left, right));
  };
  const source = (name: string) => readRecords(sortInput(active, name, checking ? "open failed" : "cannot read"), delimiter, resources);
  let failed = false;
  try {
    if (checking) {
      let name: string | undefined;
      for await (const next of names) {
        if (name !== undefined) throw new UsageError(`extra operand '${next}' not allowed with -${parsed.flags.has("C") ? "C" : "c"}`);
        name = next;
      }
      let previous: SortRecord | undefined, ordinal = 0;
      let readFailed = false;
      try {
        for await (const record of source(name!)) {
          let recordFailed = false;
          ordinal++;
          try {
            if (previous && (await compare(previous, record) > 0 || parsed.flags.has("u") && await keyCompare(previous, record) === 0)) {
              if (!parsed.flags.has("C")) {
                await writeBytes(active.stderr, encoder.encode(`sort: ${name}:${ordinal}: disorder: `), active.signal);
                for await (const bytes of record.chunks()) await writeBytes(active.stderr, bytes, active.signal);
                await writeBytes(active.stderr, recordSeparators[delimiter], active.signal);
              }
              return { exitCode: 1 };
            }
            await previous?.close();
            previous = record;
          } catch (error) { recordFailed = true; throw error; }
          finally { if (previous !== record) await record.close().catch(error => { if (!recordFailed) throw error; }); }
        }
      } catch (error) { readFailed = true; throw error; }
      finally { await previous?.close().catch(error => { if (!readFailed) throw error; }); }
      return { exitCode: 0 };
    }
    const runs = new SortRuns(resources, compare);
    let ordered: AsyncIterable<SortRecord>;
    if (parsed.flags.has("m")) {
      if (filesFrom === undefined && operands.length <= limits.mergeFanIn) ordered = mergeRecords(operands.map(source), compare);
      else {
        let batch: string[] = [];
        for await (const name of names) {
          batch.push(name);
          if (batch.length === limits.mergeFanIn) {
            await runs.add(await runs.save(mergeRecords(batch.map(source), compare)));
            batch = [];
          }
        }
        if (batch.length) await runs.add(await runs.save(mergeRecords(batch.map(source), compare)));
        ordered = runs.finish();
      }
      // Read every source before opening an output path, including unknown aliases.
      if (destination !== undefined) ordered = runs.read(await runs.save(ordered));
    } else if (simple && !debug && filesFrom === undefined) {
      const packed = await packedSort(operands.map(name => sortInput(active, name)), delimiter, resources, runs, direction, parsed.flags.has("u"), destination !== undefined, compare);
      if ("output" in packed) {
        await emitRecords(context, packed.output, destination);
        return { exitCode: 0 };
      }
      ordered = packed.records;
    } else {
      const all = (async function* () { for await (const name of names) yield* source(name); })();
      ordered = await runs.sort(all, work);
    }
    const outputRecords = (async function* (): ByteSource {
      let previous: SortRecord | undefined;
      let readFailed = false;
      try {
        for await (const record of ordered) {
          let recordFailed = false;
          try {
            if (parsed.flags.has("u") && previous && await keyCompare(previous, record) === 0) continue;
            await previous?.close(); previous = undefined;
            if (debug) yield* annotateRecord(record, keys, parsed.flags, separator, work);
            else {
              yield* record.chunks();
              yield recordSeparators[delimiter];
            }
            if (parsed.flags.has("u")) previous = record;
          } catch (error) { recordFailed = true; throw error; }
          finally { if (previous !== record) await record.close().catch(error => { if (!recordFailed) throw error; }); }
        }
      } catch (error) { readFailed = true; throw error; }
      finally { await previous?.close().catch(error => { if (!readFailed) throw error; }); }
    })();
    await emitRecords(context, outputRecords, destination, parsed.flags.has("m"));
    return { exitCode: 0 };
  } catch (error) { failed = true; throw error; }
  finally {
    await resources.close().catch(error => { if (!failed) throw error; });
  }
}

export function createSortCommand(settings: SortCommandsOptions = {}): CommandDefinition {
  resolveSortLimits(settings.limits);
  return { ...define("sort", context => {
    runYieldCheckpoint(context.signal);
    return executeSort(context, settings);
  }, 2), filesystemRequirements: textOutputRequirements };
}

async function compareRecordBytes(left: SortRecord, right: SortRecord, work: SortWork): Promise<number> {
  await work.charge();
  const length = Math.min(left.length, right.length);
  for (let offset = 0; offset < length; offset += 16 * 1024) {
    const count = Math.min(16 * 1024, length - offset);
    const first = await left.read(offset, count), second = await right.read(offset, count);
    const result = await compareSortBytes(first, second, work);
    if (result) return result;
  }
  return left.length - right.length;
}
