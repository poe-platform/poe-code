import { resolveFusePath } from "@poe-code/safe-fs/runtime-core";
import "../shell/sync-extra-evaluators.js";
import { compareByteArrays, encodeBytes, indexOfBytes } from "../byte-encoding.js";
import { PublicDiagnostic } from "../diagnostics.js";
import { createBufferedOutput, FsError, getCommandArguments, type ByteSource, type CommandContext, type CommandDefinition } from "../contracts/index.js";
import { RETURN_EXIT_ONE, RETURN_EXIT_ZERO, assertInputRequirements, bufferLimit, codeOf, define, diagnostic, input, options, output, outputRange, pathOf, RESOLVED_EXIT_ZERO, UsageError, value } from "./internal.js";
import { assertCommandRequirements } from "../contracts/command-requirements.js";
import { inputRequirements, textOutputRequirements } from "./portable-requirements.js";
import { hasYieldCheckpoint, runYieldCheckpoint } from "../contracts/yield.js";
import { RecordBuffer } from "./record-buffer.js";
import { createSortCommand } from "./sort/index.js";
import { SortWork, sortRecords } from "safe-bash-command-sort/work";
import { compareCopyIdentity } from "./copy-identity.js";
import { openFileOutput } from "../contracts/filesystem-output.js";
import { gnuInformationSync } from "./gnu-information.js";
import { utf8Locale } from "../shell/locale.js";

interface CutRange { start: number; end: number }

// GNU cut reserves UINTMAX_MAX for open-ended ranges.
const CUT_UINTMAX_MAX = 18446744073709551615n;

async function cutRanges(list: string, mode: string, work: SortWork): Promise<CutRange[]> {
  const ranges: CutRange[] = [];
  let tokenStart = 0;
  let dash = -1;
  let start = 0n;
  let end = 0n;
  let invalid = false;
  for (let index = 0; index <= list.length; index++) {
    const checkpoint = work.charge();
    if (checkpoint) await checkpoint;
    const character = list[index];
    if (character === "," || character === " " || character === "\t" || index === list.length) {
      if (index === tokenStart) throw new PublicDiagnostic("invalid range ''");
      if (invalid || (dash === tokenStart && dash === index - 1)) throw new UsageError(`invalid range '${list.slice(tokenStart, index)}'`);
      if (dash === tokenStart) start = 1n;
      if (dash < 0) end = start;
      const openEnd = dash >= 0 && dash === index - 1;
      if (openEnd) end = CUT_UINTMAX_MAX;
      if (start < 1n) throw new UsageError(`invalid number '${list.slice(tokenStart, dash < 0 ? index : dash)}'`);
      if (!openEnd && end < 1n) throw new UsageError(`invalid number '${list.slice(dash < 0 ? tokenStart : dash + 1, index)}'`);
      if (start >= CUT_UINTMAX_MAX || (!openEnd && end >= CUT_UINTMAX_MAX)) throw new PublicDiagnostic(`invalid number in range '${list.slice(tokenStart, index)}'`);
      if (end < start) throw new PublicDiagnostic(`invalid decreasing range '${list.slice(tokenStart, index)}'`);
      // Validate exact endpoints before converting to numeric buffer positions.
      // Rounding above the safe integer limit cannot affect an in-memory record.
      ranges.push({ start: Number(start), end: openEnd ? Infinity : Number(end) });
      tokenStart = index + 1;
      dash = -1;
      start = 0n;
      end = 0n;
      invalid = false;
    } else if (character === "-" && dash >= 0) {
      throw new PublicDiagnostic(`invalid ${mode === "f" ? "field" : "byte or character"} range\nTry 'cut --help' for more information.`);
    } else if (character === "-" && dash < 0) {
      dash = index;
    } else {
      const digit = list.charCodeAt(index) - 48;
      if (digit < 0 || digit > 9) invalid = true;
      else if (dash < 0) {
        if (start < CUT_UINTMAX_MAX) start = start * 10n + BigInt(digit);
      } else if (end < CUT_UINTMAX_MAX) end = end * 10n + BigInt(digit);
    }
  }
  const ordered = await sortRecords(ranges, (left, right) => left.start - right.start, work);
  const normalized: CutRange[] = [];
  for (const range of ordered) {
    const checkpoint = work.charge();
    if (checkpoint) await checkpoint;
    const previous = normalized.at(-1);
    if (previous && range.start <= previous.end) previous.end = Math.max(previous.end, range.end);
    else normalized.push(range);
  }
  return normalized;
}


function writeUniqCountBytes(writeByte: (b: number) => void, count: number): void {
  const digits = String(count);
  const pad = 7 - digits.length;
  for (let i = 0; i < pad; i++) writeByte(32);
  for (let i = 0; i < digits.length; i++) writeByte(digits.charCodeAt(i));
  writeByte(32);
}

class CutOutput {
  readonly #buffer: Uint8Array;
  #used = 0;

  constructor(readonly context: CommandContext, readonly work: SortWork) {
    this.#buffer = new Uint8Array(64 * 1024);
  }

  get remaining(): number {
    return this.#buffer.length - this.#used;
  }

  writeRangeUncharged(source: Uint8Array, start: number, end: number): number {
    const len = end - start;
    const buf = this.#buffer;
    let dst = this.#used;
    for (let i = start; i < end; i++) buf[dst++] = source[i]!;
    this.#used = dst;
    return len;
  }

  writeByteUncharged(byte: number): void {
    this.#buffer[this.#used++] = byte;
  }

  write(bytes: Uint8Array): Promise<void> | undefined {
    if (bytes.length <= 4096 && this.#used + bytes.length < this.#buffer.length) {
      const checkpoint = this.work.charge(bytes.length);
      this.#buffer.set(bytes, this.#used);
      this.#used += bytes.length;
      return checkpoint;
    }
    return this.#writeSlow(bytes);
  }

  writeRange(source: Uint8Array, start: number, end: number): Promise<void> | undefined {
    const len = end - start;
    if (len <= 4096 && this.#used + len < this.#buffer.length) {
      const checkpoint = this.work.charge(len);
      for (let i = 0; i < len; i++) this.#buffer[this.#used + i] = source[start + i]!;
      this.#used += len;
      return checkpoint;
    }
    return this.#writeSlow(source.subarray(start, end));
  }

  writeByte(byte: number): Promise<void> | undefined {
    if (this.#used + 1 < this.#buffer.length) {
      const checkpoint = this.work.charge(1);
      this.#buffer[this.#used++] = byte;
      return checkpoint;
    }
    return this.#writeSlow(Uint8Array.of(byte));
  }

  async #writeSlow(bytes: Uint8Array): Promise<void> {
    for (let offset = 0; offset < bytes.length;) {
      const length = Math.min(4096, bytes.length - offset, this.#buffer.length - this.#used);
      const checkpoint = this.work.charge(length);
      if (checkpoint) await checkpoint;
      this.#buffer.set(bytes.subarray(offset, offset + length), this.#used);
      this.#used += length;
      offset += length;
      if (this.#used === this.#buffer.length) await this.flush();
    }
  }

  async flush(): Promise<void> {
    if (!this.#used) return;
    const bytes = this.#buffer.slice(0, this.#used);
    this.#used = 0;
    await output(this.context, bytes);
  }

}

function cutFieldBoundary(record: Uint8Array, separator: Uint8Array, start: number, work: SortWork, recordLength = record.length, discardedFieldBytes = 0): number | Promise<number> {
  if (recordLength - start <= 4096) {
    const found = separator.length === 1
      ? record.indexOf(separator[0]!, start)
      : indexOfBytes(record, separator, start);
    const charged = start === record.length ? discardedFieldBytes : found < 0 ? record.length - start : found - start + separator.length;
    const checkpoint = work.charge(charged);
    return checkpoint ? checkpoint.then(() => found) : found;
  }
  return cutFieldBoundarySlow(record, separator, start, work, discardedFieldBytes);
}

async function cutFieldBoundarySlow(record: Uint8Array, separator: Uint8Array, start: number, work: SortWork, discardedFieldBytes: number): Promise<number> {
  if (start === record.length) {
    for (let remaining = discardedFieldBytes; remaining > 0; remaining -= 4096) {
      const checkpoint = work.charge(Math.min(4096, remaining));
      if (checkpoint) await checkpoint;
    }
    return -1;
  }
  for (let offset = start; offset < record.length; offset += 4096) {
    const window = record.subarray(offset, Math.min(record.length, offset + 4096 + separator.length - 1));
    const found = indexOfBytes(window, separator);
    const checkpoint = work.charge(found < 0 ? Math.min(4096, window.length) : found + separator.length);
    if (checkpoint) await checkpoint;
    if (found >= 0) return offset + found;
  }
  return -1;
}

const EMPTY_OPERANDS: readonly string[] = Object.freeze([]);

async function admitTextOutput(context: CommandContext, destination: string | undefined): Promise<void> {
  if (destination === undefined) return;
  assertCommandRequirements(context, textOutputRequirements, ["output"]);
}

async function emitRecords(context: CommandContext, records: ByteSource, destination?: string): Promise<void> {
  if (destination === undefined) {
    const buffered = createBufferedOutput(context.stdout, context.signal);
    try {
      for await (const bytes of records) {
        await buffered.write(bytes);
        await buffered.flush();
      }
    }
    finally { if (!context.signal.aborted) await buffered.flush(); }
    return;
  }
  void context.registerCleanup;
  await admitTextOutput(context, destination);
  const destinationOutput = await openFileOutput(context, pathOf(context, destination), {flag:"w"});
  try {
    for await (const bytes of records) await destinationOutput.sink.write(bytes);
    await destinationOutput.finish();
  } catch (error) {
    await destinationOutput.abort(error);
    throw error;
  }
}

async function executeCutGeneral(context: CommandContext): Promise<{ exitCode: number }> {
      const long: Readonly<Record<string, string | false>> = { bytes: "b", characters: "c", fields: "f", delimiter: "d", "only-delimited": "s", "zero-terminated": "z", "output-delimiter": "output-delimiter:", complement: false, help: false, version: false };
      const args = [...context.args];
      for (let index = 0; index < args.length; index++) {
        const argument = args[index]!;
        if (argument === "--") break;
        if (argument.startsWith("--")) {
          const equals = argument.indexOf("=");
          const name = argument.slice(2, equals < 0 ? undefined : equals);
          const matches = Object.hasOwn(long, name) ? [name] : Object.keys(long).filter(option => option.startsWith(name));
          if (matches.length > 1) throw new PublicDiagnostic(`option '--${name}' is ambiguous; possibilities: ${matches.map(option => `'--${option}'`).join(" ")}`);
          if (matches.length === 0) throw new UsageError(`unrecognized option '${argument}'`);
          const option = matches[0]!;
          args[index] = `--${option}${equals < 0 ? "" : argument.slice(equals)}`;
          if ((option === "help" || option === "version") && equals < 0) {
            const information = gnuInformationSync("cut", args.slice(0, index + 1));
            if (information !== undefined) {
              await output(context, information);
              return { exitCode: 0 };
            }
          }
          const alias = long[option];
          if (equals < 0 && typeof alias === "string" && (alias.endsWith(":") || "bcfd".includes(alias))) index++;
        } else if (argument.startsWith("-")) {
          for (let offset = 1; offset < argument.length; offset++) {
            if (!"bcfd".includes(argument[offset]!)) continue;
            if (offset === argument.length - 1) index++;
            break;
          }
        }
      }
      const argumentValues = getCommandArguments(context);
      let separator: Uint8Array = Uint8Array.of(9);
      let outputDelimiter: Uint8Array | undefined;
      const parsed = options(args, "b:c:f:d:nsz", long, false, undefined, (key, index, offset) => {
        if (key !== "d" && key !== "output-delimiter") return;
        // Long-option normalization expands abbreviations; slice the original
        // ASCII option prefix so the delimiter retains its original bytes.
        if (offset > 0 && args[index]!.startsWith("--")) offset = context.args[index]!.indexOf("=") + 1;
        const bytes = argumentValues.bytes(index)!.subarray(offset);
        const delimiter = bytes.length === 0 ? Uint8Array.of(0) : bytes;
        if (key === "d") separator = delimiter;
        else outputDelimiter = delimiter;
      });
      const listCount = ["b", "c", "f"].reduce((count, mode) => count + (parsed.values.get(mode)?.length ?? 0), 0);
      if (listCount > 1) throw new PublicDiagnostic("only one list may be specified");
      await assertInputRequirements(context, parsed.operands);
      const modes = ["b", "c", "f"].filter(mode => parsed.flags.has(mode));
      if (modes.length !== 1) throw new UsageError("exactly one byte, character, or field list is required");
      const mode = modes[0]!;
      const locale = context.env.LC_ALL || context.env.LC_CTYPE || context.env.LANG;
      const byteSelection = mode === "b" || (mode === "c" && (locale === "C" || locale === "POSIX"));
      if (mode !== "f" && (parsed.flags.has("d") || parsed.flags.has("s"))) throw new UsageError("delimiter options require field mode");
      const work = new SortWork(context.signal);
      const ranges = await cutRanges(value(parsed, mode)!, mode, work);
      const complement = parsed.flags.has("complement");
      const retainThrough = byteSelection && !complement ? ranges.at(-1)!.end : Infinity;
      const delimiter = value(parsed, "d") ?? "\t";
      if (delimiter.length !== 0 && delimiter.length !== (delimiter.codePointAt(0)! > 0xffff ? 2 : 1)) throw new UsageError("delimiter must be a single character");
      const recordDelimiter = parsed.flags.has("z") ? 0 : 10;
      const outputDelimiterBytes = outputDelimiter ?? separator;
      const writer = new CutOutput(context, work);
      let exitCode = 0;
      for (const name of parsed.operands.length ? parsed.operands : ["-"]) {
        try {
          try {
            const onlyDelimited = parsed.flags.has("s");
            const fastSingleByteField = mode === "f" && separator.length === 1;
            const sepByte = separator[0]!;
            const matchingDelimiters = fastSingleByteField && sepByte === recordDelimiter;
            const retainedFields = fastSingleByteField && !matchingDelimiters && !complement && ranges.at(-1)!.end <= 4096 ? ranges.at(-1)!.end : Infinity;
            let remainingFields = retainedFields;
            let discardedFieldBytes = 0;
            let discardedFieldEnded = false;
            const retainedFieldEnd = (bytes: Uint8Array, start: number, end: number): number => {
              if (start === end || !Number.isFinite(remainingFields)) return end;
              let cursor = start;
              while (remainingFields > 0) {
                const boundary = bytes.indexOf(sepByte, cursor);
                if (boundary < 0 || boundary >= end) return end;
                cursor = boundary + 1;
                remainingFields--;
              }
              if (!discardedFieldEnded) {
                const boundary = bytes.indexOf(sepByte, cursor);
                discardedFieldEnded = boundary >= 0 && boundary < end;
                discardedFieldBytes += (discardedFieldEnded ? boundary + 1 : end) - cursor;
              }
              return cursor;
            };
            let field = 0;
            let fieldCursor = 0;
            let emittedField = false;
            const processMatchingField = async (bytes: Uint8Array, terminated: boolean) => {
              const checkpoint = work.charge(bytes.length + 1);
              if (checkpoint) await checkpoint;
              field++;
              while (fieldCursor < ranges.length && field > ranges[fieldCursor]!.end) fieldCursor++;
              const included = fieldCursor < ranges.length && field >= ranges[fieldCursor]!.start;
              // An unterminated first field has no delimiter, so -s alone decides
              // whether to pass it through, regardless of the field selection.
              if (field === 1 && !terminated ? !onlyDelimited : included !== complement) {
                if (emittedField) await writer.write(outputDelimiterBytes);
                await writer.write(bytes);
                emittedField = true;
              }
            };
            const outDelimLen = outputDelimiterBytes.length;
            const processFastFieldRangeSlow = async (buf: Uint8Array, lineStart: number, lineEnd: number) => {
              context.signal.throwIfAborted();
              let boundary = buf.indexOf(sepByte, lineStart);
              if (boundary >= lineEnd) boundary = -1;
              const c0 = work.charge(boundary < 0 ? lineEnd - lineStart : boundary - lineStart + 1);
              if (c0) await c0;
              if (boundary < 0) {
                if (onlyDelimited) return;
                const w = writer.writeRange(buf, lineStart, lineEnd);
                if (w) await w;
              } else {
                let cursor = 0;
                let field = 1;
                let start = lineStart;
                let emitted = false;
                while (true) {
                  const cp = work.charge();
                  if (cp) await cp;
                  while (cursor < ranges.length && field > ranges[cursor]!.end) cursor++;
                  const included = cursor < ranges.length && field >= ranges[cursor]!.start;
                  if (included !== complement) {
                    if (emitted) {
                      const w1 = writer.write(outputDelimiterBytes);
                      if (w1) await w1;
                    }
                    const w2 = writer.writeRange(buf, start, boundary < 0 ? lineEnd : boundary);
                    if (w2) await w2;
                    emitted = true;
                  }
                  field++;
                  if (boundary < 0 || (!complement && cursor >= ranges.length)) break;
                  start = boundary + 1;
                  boundary = start <= lineEnd ? buf.indexOf(sepByte, start) : -1;
                  if (boundary >= lineEnd) boundary = -1;
                  const cn = work.charge(start === lineEnd ? discardedFieldBytes : boundary < 0 ? lineEnd - start : boundary - start + 1);
                  if (cn) await cn;
                }
              }
              const wd = writer.writeByte(recordDelimiter);
              if (wd) await wd;
            };
            const processFastFieldRange = (buf: Uint8Array, lineStart: number, lineEnd: number, recordLength = lineEnd - lineStart): Promise<void> | undefined => {
              const lineLen = recordLength;
              if (writer.remaining <= lineLen * (outDelimLen > 1 ? outDelimLen : 1) + 1) {
                return processFastFieldRangeSlow(buf, lineStart, lineEnd);
              }
              context.signal.throwIfAborted();
              let boundary = buf.indexOf(sepByte, lineStart);
              if (boundary >= lineEnd) boundary = -1;
              let totalCharge = boundary < 0 ? lineLen : boundary - lineStart + 1;
              if (boundary < 0) {
                if (onlyDelimited) return work.charge(totalCharge);
                totalCharge += writer.writeRangeUncharged(buf, lineStart, lineEnd);
              } else {
                let cursor = 0;
                let field = 1;
                let start = lineStart;
                let emitted = false;
                while (true) {
                  totalCharge += 1;
                  while (cursor < ranges.length && field > ranges[cursor]!.end) cursor++;
                  const included = cursor < ranges.length && field >= ranges[cursor]!.start;
                  if (included !== complement) {
                    if (emitted) {
                      totalCharge += writer.writeRangeUncharged(outputDelimiterBytes, 0, outDelimLen);
                    }
                    totalCharge += writer.writeRangeUncharged(buf, start, boundary < 0 ? lineEnd : boundary);
                    emitted = true;
                  }
                  field++;
                  if (boundary < 0 || (!complement && cursor >= ranges.length)) break;
                  start = boundary + 1;
                  boundary = start <= lineEnd ? buf.indexOf(sepByte, start) : -1;
                  if (boundary >= lineEnd) boundary = -1;
                  totalCharge += start === lineEnd ? discardedFieldBytes : boundary < 0 ? lineEnd - start : boundary - start + 1;
                }
              }
              writer.writeByteUncharged(recordDelimiter);
              totalCharge += 1;
              return work.charge(totalCharge);
            };
            const canFastSliceCut = (byteSelection || mode === "c") && !complement && ranges.length <= 16;
            const processFastSliceRange = (buf: Uint8Array, lineStart: number, lineEnd: number): Promise<void> | undefined | null => {
              const lineLen = lineEnd - lineStart;
              if (writer.remaining <= lineLen + (outputDelimiter !== undefined ? Math.max(0, ranges.length - 1) * outDelimLen : 0) + 1) {
                return null;
              }
              if (!byteSelection) {
                for (let i = lineStart; i < lineEnd; i++) {
                  if (buf[i]! >= 0x80) return null;
                }
              }
              context.signal.throwIfAborted();
              let totalCharge = lineLen + 1;
              let emitted = false;
              for (let rIdx = 0; rIdx < ranges.length; rIdx++) {
                const r = ranges[rIdx]!;
                const s = lineStart + r.start - 1;
                if (s >= lineEnd) break;
                const e = Math.min(lineEnd, lineStart + r.end);
                if (e > s) {
                  if (emitted && outputDelimiter !== undefined) {
                    totalCharge += writer.writeRangeUncharged(outputDelimiterBytes, 0, outDelimLen);
                  }
                  totalCharge += writer.writeRangeUncharged(buf, s, e);
                  emitted = true;
                }
              }
              writer.writeByteUncharged(recordDelimiter);
              return work.charge(totalCharge);
            };
            const processLineBytes = async (lineBytes: Uint8Array, recordLength = lineBytes.length) => {
              context.signal.throwIfAborted();
              let cursor = 0;
              const selected = (position: number) => {
                while (cursor < ranges.length && position > ranges[cursor]!.end) cursor++;
                const included = cursor < ranges.length && position >= ranges[cursor]!.start;
                return included !== complement ? cursor : -1;
              };
              if (mode === "f") {
                const record = encodeBytes(lineBytes.buffer, lineBytes.byteOffset, lineBytes.byteLength);
                const b0 = cutFieldBoundary(record, separator, 0, work, recordLength, discardedFieldBytes);
                let boundary = typeof b0 === "number" ? b0 : await b0;
                if (boundary < 0) {
                  if (onlyDelimited) return;
                  const w = writer.write(lineBytes);
                  if (w) await w;
                } else {
                  let field = 1;
                  let start = 0;
                  let emitted = false;
                  while (true) {
                    const checkpoint = work.charge();
                    if (checkpoint) await checkpoint;
                    if (selected(field++) >= 0) {
                      if (emitted) {
                        const w1 = writer.write(outputDelimiterBytes);
                        if (w1) await w1;
                      }
                      const w2 = writer.write(record.subarray(start, boundary < 0 ? record.length : boundary));
                      if (w2) await w2;
                      emitted = true;
                    }
                    if (boundary < 0 || (!complement && cursor >= ranges.length)) break;
                    start = boundary + separator.length;
                    const bn = cutFieldBoundary(record, separator, start, work, recordLength, discardedFieldBytes);
                    boundary = typeof bn === "number" ? bn : await bn;
                  }
                }
              } else {
                let index = 0;
                let emitted = false;
                let previousRange = -1;
                // Discarded suffix bytes retain their original selection-work charges.
                for (let offset = 0; offset < recordLength;) {
                  const end = Math.min(recordLength, offset + 4096);
                  let start = -1;
                  while (offset < end) {
                    let size = 1;
                    if (!byteSelection) {
                      const first = lineBytes[offset]!;
                      size = first >= 0xc2 && first <= 0xdf ? 2 : first >= 0xe0 && first <= 0xef ? 3 : first >= 0xf0 && first <= 0xf4 ? 4 : 1;
                      for (let byte = 1; byte < size; byte++) {
                        const next = lineBytes[offset + byte];
                        if (next === undefined || next < 0x80 || next > 0xbf || byte === 1 && (first === 0xe0 && next < 0xa0 || first === 0xed && next >= 0xa0 || first === 0xf0 && next < 0x90 || first === 0xf4 && next >= 0x90)) {
                          // Each malformed byte occupies one position; copy its original bytes.
                          size = 1;
                          break;
                        }
                      }
                    }
                    const checkpoint = work.charge(size);
                    if (checkpoint) {
                      await checkpoint;
                      if (byteSelection && !complement && cursor === ranges.length) {
                        // This byte checkpoint leaves no residual work. The suffix
                        // cannot emit anything, so preserve its checkpoints in blocks.
                        offset++;
                        while (offset < recordLength) {
                          const length = Math.min(4096, recordLength - offset);
                          const suffixCheckpoint = work.charge(length);
                          if (suffixCheckpoint) await suffixCheckpoint;
                          offset += length;
                        }
                        break;
                      }
                    }
                    const range = selected(++index);
                    if (range !== previousRange && start >= 0) { await writer.writeRange(lineBytes, start, offset); start = -1; }
                    if (range >= 0 && start < 0) {
                      if (range !== previousRange && emitted && outputDelimiter !== undefined) await writer.write(outputDelimiterBytes);
                      start = offset;
                      emitted = true;
                    }
                    offset += size;
                    previousRange = range;
                  }
                  if (start >= 0) await writer.writeRange(lineBytes, start, offset);
                }
              }
              const wd = writer.writeByte(recordDelimiter);
              if (wd) await wd;
            };
            const pending = new RecordBuffer(bufferLimit);
            let pendingLength = 0;
            try {
              for await (const chunk of input(context, name)) {
                let start = 0;
                while (start < chunk.length) {
                  const offset = chunk.indexOf(recordDelimiter, start);
                  if (offset < 0) break;
                  if (matchingDelimiters) {
                    await processMatchingField(pending.finish(undefined, chunk, start, offset), true);
                  } else if (fastSingleByteField && pendingLength === 0 && offset - start <= 4096) {
                    const p = processFastFieldRange(chunk, start, offset);
                    if (p) await p;
                  } else if (canFastSliceCut && pendingLength === 0 && offset - start <= 4096) {
                    const p = processFastSliceRange(chunk, start, offset);
                    if (p === null) {
                      await processLineBytes(chunk.subarray(start, offset));
                    } else if (p) {
                      await p;
                    }
                  } else {
                    const end = Math.min(pendingLength === 0 ? offset : retainedFieldEnd(chunk, start, offset), start + Math.max(0, retainThrough - pending.size));
                    await processLineBytes(pending.finish(undefined, chunk, start, end), pendingLength + offset - start);
                  }
                  pendingLength = 0;
                  remainingFields = retainedFields;
                  discardedFieldBytes = 0;
                  discardedFieldEnded = false;
                  start = offset + 1;
                }
                pending.append(chunk, start, Math.min(retainedFieldEnd(chunk, start, chunk.length), start + Math.max(0, retainThrough - pending.size)));
                pendingLength += chunk.length - start;
                await writer.flush();
              }
              if (pendingLength) {
                const finalBytes = pending.finish();
                if (matchingDelimiters) {
                  await processMatchingField(finalBytes, false);
                } else if (fastSingleByteField && pendingLength <= 4096) {
                  const p = processFastFieldRange(finalBytes, 0, finalBytes.length, pendingLength);
                  if (p) await p;
                } else {
                  await processLineBytes(finalBytes, pendingLength);
                }
              }
              if (matchingDelimiters && field > 0 && (!onlyDelimited || emittedField || field > 1)) {
                await writer.writeByte(recordDelimiter);
              }
            } finally {
              pending.clear();
            }
          } finally {
            await writer.flush();
          }
        } catch (error) { await diagnostic(context, error); exitCode = 1; }
      }
      return { exitCode };
}

const syncResolved = Symbol.for("safe-bash.syncResolved");
function isSyncResolved(promise: unknown): boolean {
  return Boolean(promise && typeof promise === "object" && (promise as Record<symbol, unknown>)[syncResolved]);
}

function uniqFieldBlankWidth(bytes: Uint8Array, offset: number, byteLocale: boolean): number {
  const first = bytes[offset];
  if (first === 9 || first === 10 || first === 32) return 1;
  if (byteLocale) return 0;
  // GNU/Linux UTF-8 isblank, plus LF above. Match complete byte sequences so
  // malformed UTF-8 elsewhere in a record cannot hide a valid field boundary.
  const second = bytes[offset + 1];
  const third = bytes[offset + 2];
  if (first === 0xe1 && second === 0x9a && third === 0x80
    || first === 0xe2 && second === 0x80 && third !== undefined && third >= 0x80 && third <= 0x8a && third !== 0x87
    || first === 0xe2 && second === 0x81 && third === 0x9f
    || first === 0xe3 && second === 0x80 && third === 0x80) return 3;
  return 0;
}

function uniqCount(text: string): number {
  let start = 0;
  while (start < text.length && " \t\n\v\f\r".includes(text[start]!)) start++;
  const negative = text[start] === "-";
  if (negative || text[start] === "+") start++;
  if (start === text.length) throw new UsageError(`invalid number '${text}'`);
  for (let index = start; index < text.length; index++) {
    if (text[index]! < "0" || text[index]! > "9" || negative && text[index] !== "0") throw new UsageError(`invalid number '${text}'`);
  }
  // Counts beyond numeric precision (including Infinity) exceed any record.
  return Number(text);
}

async function executeUniqGeneral(context: CommandContext, preReadSource?: ByteSource): Promise<{ exitCode: number }> {
  const longOptions = { count: "c", repeated: "d", unique: "u", "all-repeated": "all-repeated:", group: "group:", "ignore-case": "i", "skip-fields": "f", "skip-chars": "s", "check-chars": "w", "zero-terminated": "z", help: false, version: false } as const;
  let ended = false;
  let optionValue = false;
  let informationIndex: number | undefined;
  const versionText = context.env._POSIX2_VERSION?.trimStart() ?? "";
  const versionDigits = versionText.startsWith("+") || versionText.startsWith("-") ? versionText.slice(1) : versionText;
  const posixVersion = versionDigits.length > 0 && [...versionDigits].every(character => character >= "0" && character <= "9") ? Number(versionText) : 200809;
  const obsoleteSkip = posixVersion < 200112 || posixVersion >= 200809;
  let skipFields = 0;
  let legacyFields = 0;
  let skipCharacters = 0;
  let width = Infinity;
  let repeatedMethod = "none";
  let groupMethod: string | undefined;
  const args = context.args.map((argument, index) => {
    if (ended) return argument;
    if (optionValue) { optionValue = false; return argument; }
    if (argument === "--") ended = true;
    else if (argument.startsWith("--")) {
      const equals = argument.indexOf("=");
      const name = argument.slice(2, equals < 0 ? undefined : equals);
      const matches = Object.keys(longOptions).filter(option => option.startsWith(name));
      if (matches.length > 1) throw new UsageError(`option '--${name}' is ambiguous; possibilities: ${matches.map(option => `'--${option}'`).join(" ")}`);
      if (matches.length === 1) argument = `--${matches[0]}${equals < 0 ? "" : argument.slice(equals)}`;
    }
    if (argument === "--help" || argument === "--version") {
      informationIndex = index;
      ended = true;
    }
    if (obsoleteSkip && argument.startsWith("+") && argument.length > 1 && [...argument.slice(1)].every(character => character >= "0" && character <= "9")) return `-s${argument.slice(1)}`;
    if (["--skip-fields", "--skip-chars", "--check-chars"].includes(argument)) optionValue = true;
    else if (argument.startsWith("-") && !argument.startsWith("--")) {
      for (let offset = 1; offset < argument.length; offset++) {
        if (!"fsw".includes(argument[offset]!)) continue;
        optionValue = offset === argument.length - 1;
        break;
      }
    }
    if (context.env.POSIXLY_CORRECT !== undefined && (!argument.startsWith("-") || argument === "-")) ended = true;
    if (argument === "--all-repeated") return "--all-repeated=none";
    if (argument === "--group") return "--group=separate";
    return argument;
  });
  const operandIndices: number[] = [];
  const parsed = options(informationIndex === undefined ? args : args.slice(0, informationIndex + 1), "0123456789cduiDf:s:w:z", longOptions, context.env.POSIXLY_CORRECT !== undefined, index => { operandIndices.push(index); }, undefined, (option, method) => {
    if (option >= "0" && option <= "9") {
      legacyFields = Math.min(Number.MAX_SAFE_INTEGER, legacyFields * 10 + Number(option));
      skipFields = legacyFields;
    } else if (option === "f" || option === "s" || option === "w") {
      let count: number;
      try { count = uniqCount(method!); }
      catch (error) {
        if (error instanceof UsageError) throw new PublicDiagnostic(error.message);
        throw error;
      }
      if (option === "f") {
        skipFields = count;
        legacyFields = 0;
      }
      else if (option === "s") skipCharacters = count;
      else width = count;
    } else if (option === "D") repeatedMethod = "none";
    else if (option === "all-repeated" || option === "group") {
      const methods = option === "all-repeated" ? ["none", "prepend", "separate"] : ["prepend", "append", "separate", "both"];
      const matches = methods.filter(candidate => candidate.startsWith(method!));
      if (matches.length !== 1) throw new UsageError(`invalid argument '${method}' for '--${option}'\nValid arguments are:\n${methods.map(value => `  - '${value}'`).join("\n")}`);
      if (option === "all-repeated") repeatedMethod = matches[0]!;
      else groupMethod = matches[0]!;
    }
  });
  if (informationIndex !== undefined) {
    await output(context, gnuInformationSync("uniq", [args[informationIndex]!])!);
    return { exitCode: 0 };
  }
  // Optional-argument normalization must not rename literal operand paths.
  operandIndices.forEach((index, operand) => { parsed.operands[operand] = context.args[index]!; });
  const allRepeated = parsed.flags.has("D") || parsed.flags.has("all-repeated");
  if (allRepeated && parsed.flags.has("c")) throw new UsageError("printing all duplicated lines and repeat counts is meaningless");
  if (groupMethod !== undefined && (allRepeated || ["c", "d", "u"].some(flag => parsed.flags.has(flag)))) throw new UsageError("--group is mutually exclusive with -c/-d/-D/-u");
  if (parsed.operands.length > 2) throw new PublicDiagnostic(`extra operand '${parsed.operands[2]}'`);
  const outputFile = parsed.operands[1] === "-" ? undefined : parsed.operands[1];
  await assertInputRequirements(context, parsed.operands.slice(0, 1));
  await admitTextOutput(context, outputFile);
  if (outputFile !== undefined && parsed.operands[0] !== "-") {
    const source = pathOf(context, parsed.operands[0]!);
    const destination = pathOf(context, outputFile);
    const sourceEntry=await resolveFusePath(context.fs,source,{signal:context.signal});
    try {
      let destinationEntry;
      try {destinationEntry=await resolveFusePath(context.fs,destination,{signal:context.signal});}
      catch(error){context.signal.throwIfAborted();if(codeOf(error)!=="ENOENT")throw error;}
      if(destinationEntry)try {
        if(await compareCopyIdentity(context.fs, sourceEntry,destinationEntry, { signal: context.signal })==="same")throw new UsageError("input and output must be different files");
      }finally{await destinationEntry.forget();}
    }finally{await sourceEntry.forget();}
  }
  const delimiter = parsed.flags.has("z") ? 0 : 10;
  const ignoreCase = parsed.flags.has("i");
  const hasCount = parsed.flags.has("c");
  const onlyRepeated = parsed.flags.has("d");
  const onlyUnique = parsed.flags.has("u");
  const identityKey = skipFields === 0 && skipCharacters === 0 && width === Infinity && !ignoreCase;
  const locales = ["LC_CTYPE", "LC_NUMERIC", "LC_TIME", "LC_COLLATE", "LC_MONETARY", "LC_MESSAGES",
    "LC_PAPER", "LC_NAME", "LC_ADDRESS", "LC_TELEPHONE", "LC_MEASUREMENT", "LC_IDENTIFICATION"]
    .map(category => context.env.LC_ALL || context.env[category] || context.env.LANG || "C");
  const validLocales = locales.every(locale => {
    if (locale === "C" || locale === "POSIX") return true;
    const [name, codeset] = locale.split(".");
    const encoding = codeset?.toLowerCase();
    if (locale.includes("@") || !encoding) return false;
    if (name === "C") return encoding === "utf-8" || encoding === "utf8";
    try {
      if (!Intl.Collator.supportedLocalesOf([name!.split("_").join("-")]).length) return false;
      new TextDecoder(encoding);
      return true;
    } catch { return false; }
  });
  // A failed setlocale(LC_ALL, "") leaves every category in the initial C locale.
  const encoding = locales[0]?.split(".")[1]?.toLowerCase().split("-").join("");
  const latin1 = validLocales && (encoding === "iso88591" || encoding === "latin1");
  const byteLocale = !validLocales || !utf8Locale(locales[0]!);
  const advanceCharacters = (bytes: Uint8Array, offset: number, count: number) => {
    if (byteLocale) return Math.min(bytes.length, offset + count);
    for (let character = 0; character < count && offset < bytes.length; character++) {
      const first = bytes[offset]!;
      let size = first >= 0xc2 && first <= 0xdf ? 2 : first >= 0xe0 && first <= 0xef ? 3 : first >= 0xf0 && first <= 0xf4 ? 4 : 1;
      for (let index = 1; index < size; index++) {
        const next = bytes[offset + index];
        if (next === undefined || next < 0x80 || next > 0xbf || index === 1 && (first === 0xe0 && next < 0xa0 || first === 0xed && next >= 0xa0 || first === 0xf0 && next < 0x90 || first === 0xf4 && next >= 0x90)) {
          // An invalid byte consumes one position without changing valid neighbors.
          size = 1;
          break;
        }
      }
      offset += size;
    }
    return offset;
  };
  let compareKeys = compareByteArrays;
  if (ignoreCase) {
    const fold = (byte: number) =>
      byte >= 0x61 && byte <= 0x7a || latin1 && byte >= 0xe0 && byte <= 0xfe && byte !== 0xf7 ? byte - 0x20 : byte;
    compareKeys = (left, right) => {
      for (let index = 0; index < left.length; index++) {
        if (fold(left[index]!) !== fold(right[index]!)) return 1;
      }
      return 0;
    };
  }
  const key = (bytes: Uint8Array) => {
    if (identityKey) return bytes;
    let offset = 0;
    for (let field = 0; field < skipFields && offset < bytes.length; field++) {
      let blankWidth: number;
      while (offset < bytes.length && (blankWidth = uniqFieldBlankWidth(bytes, offset, byteLocale)) > 0) offset += blankWidth;
      while (offset < bytes.length && uniqFieldBlankWidth(bytes, offset, byteLocale) === 0) offset++;
    }
    offset = advanceCharacters(bytes, offset, skipCharacters);
    return bytes.subarray(offset, width === Infinity ? undefined : advanceCharacters(bytes, offset, width));
  };
  const records = (async function* (): ByteSource {
    let previous: Uint8Array | undefined;
    let previousOwned = false;
    let previousKey: Uint8Array | undefined;
    let count = 0;
    let emittedGroup = false;
    const expanded = allRepeated || groupMethod !== undefined;
    const method = groupMethod ?? repeatedMethod;
    const selected = () => (!onlyRepeated || count > 1) && (!onlyUnique || count === 1);
    const outCap = 65536;
    let outBuf = new Uint8Array(outCap);
    let outUsed = 0;
    const flushChunks: (Uint8Array | { bytes: Uint8Array; offset: number })[] = [];
    const writeBytes = (bytes: Uint8Array, owned: boolean) => {
      let offset = 0;
      while (offset < bytes.length) {
        // Only completed, private records may be read after a sink has run.
        // Borrowed input keeps its eager snapshot before the first output await.
        if (owned && outUsed === 0 && bytes.length - offset >= outCap) {
          flushChunks.push({ bytes, offset });
          offset += outCap;
          continue;
        }
        const avail = outBuf.length - outUsed;
        const take = Math.min(avail, bytes.length - offset);
        outBuf.set(bytes.subarray(offset, offset + take), outUsed);
        outUsed += take;
        offset += take;
        if (outUsed === outBuf.length) {
          flushChunks.push(outBuf);
          outBuf = new Uint8Array(outCap);
          outUsed = 0;
        }
      }
    };
    const writeByte = (b: number) => {
      outBuf[outUsed++] = b;
      if (outUsed === outBuf.length) {
        flushChunks.push(outBuf);
        outBuf = new Uint8Array(outCap);
        outUsed = 0;
      }
    };
    const emitLine = (lineBytes: Uint8Array, owned: boolean) => {
      if (hasCount) writeUniqCountBytes(writeByte, count);
      writeBytes(lineBytes, owned);
      writeByte(delimiter);
    };
    const processLine = (lineBytes: Uint8Array, owned: boolean) => {
      context.signal.throwIfAborted();
      const currentKey = key(lineBytes);
      if (previousKey && previousKey.length === currentKey.length && compareKeys(previousKey, currentKey) === 0) {
        count++;
        if (expanded) {
          if (allRepeated && count === 2) {
            if (method === "prepend" || (method === "separate" && emittedGroup)) writeByte(delimiter);
            if (!onlyUnique) emitLine(previous!, previousOwned);
            emittedGroup = true;
          }
          // GNU -D -u emits each repeated record only when its successor arrives.
          emitLine(onlyUnique ? previous! : lineBytes, onlyUnique ? previousOwned : owned);
          if (onlyUnique) {
            previous = lineBytes;
            previousOwned = owned;
            previousKey = ignoreCase && !owned ? new Uint8Array(currentKey) : currentKey;
          }
        }
      } else {
        if (!expanded && previous !== undefined && selected()) emitLine(previous, previousOwned);
        previous = lineBytes;
        previousOwned = owned;
        previousKey = ignoreCase && !owned ? new Uint8Array(currentKey) : currentKey;
        count = 1;
        if (groupMethod !== undefined) {
          if (method === "prepend" || method === "both" || emittedGroup) writeByte(delimiter);
          emitLine(previous, previousOwned);
          emittedGroup = true;
        }
      }
    };
    const pending = new RecordBuffer(bufferLimit);
    try {
      for await (const chunk of (preReadSource ?? input(context, parsed.operands[0]))) {
        let start = 0;
        while (start < chunk.length) {
          const offset = chunk.indexOf(delimiter, start);
          if (offset < 0) break;
          const owned = pending.size !== 0;
          const lineBytes = owned ? pending.finish(undefined, chunk, start, offset) : chunk.subarray(start, offset);
          if (lineBytes.length > bufferLimit) throw new FsError("EFBIG", { message: "line buffer limit exceeded" });
          processLine(lineBytes, owned);
          while (flushChunks.length) {
            const queued = flushChunks.shift()!;
            yield queued instanceof Uint8Array ? queued : new Uint8Array(queued.bytes.subarray(queued.offset, queued.offset + outCap));
          }
          start = offset + 1;
        }
        if (previous && pending.size === 0 && previous.buffer === chunk.buffer) {
          previous = new Uint8Array(previous);
          previousOwned = true;
          if (previousKey?.buffer === chunk.buffer) previousKey = key(previous);
        }
        pending.append(chunk, start);
        if (outUsed > 0) {
          yield outBuf.slice(0, outUsed);
          outUsed = 0;
        }
      }
      if (pending.size) {
        processLine(pending.finish(undefined), true);
        while (flushChunks.length) {
          const queued = flushChunks.shift()!;
          yield queued instanceof Uint8Array ? queued : new Uint8Array(queued.bytes.subarray(queued.offset, queued.offset + outCap));
        }
      }
    } finally {
      pending.clear();
    }
    if (!expanded && previous !== undefined && selected()) emitLine(previous, previousOwned);
    if (emittedGroup && (method === "append" || method === "both")) writeByte(delimiter);
    while (flushChunks.length) {
      const queued = flushChunks.shift()!;
      yield queued instanceof Uint8Array ? queued : new Uint8Array(queued.bytes.subarray(queued.offset, queued.offset + outCap));
    }
    if (outUsed > 0) yield outBuf.subarray(0, outUsed);
  })();
  try {
    await emitRecords(context, records, outputFile);
  } catch (error) {
    context.signal.throwIfAborted();
    const consumer = outputFile === undefined ? context.stdout.ownedOutput?.consumerClosed : undefined;
    if (consumer?.aborted && consumer.reason === error && error instanceof FsError && error.code === "EPIPE") return { exitCode: 141 };
    await diagnostic(context, error);
    return { exitCode: 1 };
  }
  return { exitCode: 0 };
}

export function textCommands(): CommandDefinition[] {
  return [
    createSortCommand(),
    define("uniq", context => {
      if (!hasYieldCheckpoint(context.signal)) {
        let fastHasCount = false;
        let fastOnlyRepeated = false;
        let fastOnlyUnique = false;
        let fastIgnoreCase = false;
        let canFast = true;
        for (let i = 0; i < context.args.length; i++) {
          const a = context.args[i]!;
          if (a.length < 2 || a.charCodeAt(0) !== 45 || a.charCodeAt(1) === 45) {
            canFast = false;
            break;
          }
          for (let j = 1; j < a.length; j++) {
            const ch = a.charCodeAt(j);
            if (ch === 99) fastHasCount = true;
            else if (ch === 100) fastOnlyRepeated = true;
            else if (ch === 117) fastOnlyUnique = true;
            else if (ch === 105) fastIgnoreCase = true;
            else {
              canFast = false;
              break;
            }
          }
          if (!canFast) break;
        }
        if (canFast) {
          assertInputRequirements(context, EMPTY_OPERANDS);
          const srcIter = input(context, "-")[Symbol.asyncIterator]() as AsyncIterator<Uint8Array> & {
            tryNextSync?: () => IteratorResult<Uint8Array> | undefined;
          };
          if (typeof srcIter.tryNextSync === "function") {
            let res1: IteratorResult<Uint8Array> | undefined;
            try {
              res1 = srcIter.tryNextSync();
            } catch (error) {
              return diagnostic(context, error).then(RETURN_EXIT_ONE);
            }
            if (res1 !== undefined) {
              if (res1.done) return RESOLVED_EXIT_ZERO;
              const chunk = res1.value;
              let res2: IteratorResult<Uint8Array> | undefined;
              try {
                res2 = srcIter.tryNextSync();
              } catch (error) {
                return diagnostic(context, error).then(RETURN_EXIT_ONE);
              }
              if (res2 !== undefined && res2.done && chunk.length <= 65536) {
                const outBuf = new Uint8Array(128 * 1024);
                let outUsed = 0;
                let prevStart = -1;
                let prevEnd = -1;
                let count = 0;
                const emitFast = () => {
                  if ((fastOnlyRepeated && count <= 1) || (fastOnlyUnique && count !== 1)) return true;
                  const lineLen = prevEnd - prevStart;
                  if (outUsed + lineLen + 18 > outBuf.length) return false;
                  if (fastHasCount) {
                    const digits = String(count);
                    const pad = 7 - digits.length;
                    for (let k = 0; k < pad; k++) outBuf[outUsed++] = 32;
                    for (let k = 0; k < digits.length; k++) outBuf[outUsed++] = digits.charCodeAt(k);
                    outBuf[outUsed++] = 32;
                  }
                  for (let k = prevStart; k < prevEnd; k++) outBuf[outUsed++] = chunk[k]!;
                  outBuf[outUsed++] = 10;
                  return true;
                };
                let start = 0;
                let fits = true;
                while (start < chunk.length) {
                  let offset = chunk.indexOf(10, start);
                  if (offset < 0) offset = chunk.length;
                  context.signal.throwIfAborted();
                  const lineLen = offset - start;
                  let same = false;
                  if (prevStart >= 0 && prevEnd - prevStart === lineLen) {
                    same = true;
                    if (fastIgnoreCase) {
                      for (let k = 0; k < lineLen; k++) {
                        const a = chunk[prevStart + k]!;
                        const b = chunk[start + k]!;
                        const fa = a >= 97 && a <= 122 ? a - 32 : a;
                        const fb = b >= 97 && b <= 122 ? b - 32 : b;
                        if (fa !== fb) { same = false; break; }
                      }
                    } else {
                      for (let k = 0; k < lineLen; k++) {
                        if (chunk[prevStart + k] !== chunk[start + k]) { same = false; break; }
                      }
                    }
                  }
                  if (same) {
                    count++;
                  } else {
                    if (prevStart >= 0 && !emitFast()) { fits = false; break; }
                    prevStart = start;
                    prevEnd = offset;
                    count = 1;
                  }
                  start = offset + 1;
                }
                if (fits && (prevStart < 0 || emitFast())) {
                  if (outUsed === 0) return RESOLVED_EXIT_ZERO;
                  const p = outputRange(context, outBuf, outUsed);
                  if (isSyncResolved(p)) return RESOLVED_EXIT_ZERO;
                  return p.then(RETURN_EXIT_ZERO);
                }
              }
              return executeUniqGeneral(context, (async function* () {
                yield chunk;
                if (res2 && !res2.done) yield res2.value;
                while (true) {
                  const next = await srcIter.next();
                  if (next.done) break;
                  yield next.value;
                }
              })());
            }
          }
          return executeUniqGeneral(context, { [Symbol.asyncIterator]: () => srcIter });
        }
      }
      return executeUniqGeneral(context);
    }, 1, 1),
    define("cut", context => {
      runYieldCheckpoint(context.signal);
      if (!hasYieldCheckpoint(context.signal)) {
        const args = context.args;
        let sepByte = 9;
        let targetField = 0;
        let fieldMask = 0;
        let operand: string | undefined;
        let canFast = args.length >= 1 && args.length <= 5;
        if (canFast) {
          for (let i = 0; i < args.length; i++) {
            const a = args[i]!;
            if (a.length >= 2 && a.charCodeAt(0) === 45) {
              const opt = a.charCodeAt(1);
              if (opt === 100) {
                if (a.length > 2) {
                  if (a.length !== 3 || a.charCodeAt(2) >= 128) {
                    canFast = false;
                    break;
                  }
                  sepByte = a.charCodeAt(2);
                } else {
                  const val = args[++i];
                  if (val === undefined || val.length !== 1 || val.charCodeAt(0) >= 128) {
                    canFast = false;
                    break;
                  }
                  sepByte = val.charCodeAt(0);
                }
              } else if (opt === 102) {
                const inline = a.length > 2;
                const val = inline ? a : args[++i];
                const startJ = inline ? 2 : 0;
                if (!val || val.length <= startJ || targetField > 0 || fieldMask !== 0) {
                  canFast = false;
                  break;
                }
                let num = 0;
                for (let j = startJ; j < val.length; j++) {
                  const c = val.charCodeAt(j) - 48;
                  if (c < 0 || c > 9 || num > 100000) {
                    num = 0;
                    break;
                  }
                  num = num * 10 + c;
                }
                if (num >= 1) {
                  targetField = num;
                } else {
                  const spec = val.slice(startJ);
                  if (/^[1-9][0-9]*(?:[,-][1-9][0-9]*)+$/.test(spec)) {
                    let mask = 0;
                    let okMask = true;
                    const parts = spec.split(",");
                    for (let p = 0; p < parts.length; p++) {
                      const part = parts[p]!;
                      const dashIdx = part.indexOf("-");
                      if (dashIdx === -1) {
                        const fn = Number(part);
                        if (fn < 1 || fn > 30) { okMask = false; break; }
                        mask |= (1 << fn);
                      } else {
                        const f1 = Number(part.slice(0, dashIdx));
                        const f2 = Number(part.slice(dashIdx + 1));
                        if (!Number.isFinite(f2) || f1 < 1 || f2 < f1 || f2 > 30) { okMask = false; break; }
                        for (let fn = f1; fn <= f2; fn++) mask |= (1 << fn);
                      }
                    }
                    if (okMask && mask !== 0) fieldMask = mask;
                    else { canFast = false; break; }
                  } else {
                    canFast = false;
                    break;
                  }
                }
              } else {
                canFast = false;
                break;
              }
            } else if (operand === undefined) {
              operand = a;
            } else {
              canFast = false;
              break;
            }
          }
        }
        if (canFast && sepByte !== 10 && (targetField >= 1 || (fieldMask !== 0 && typeof (context.stdin as { tryReadAllSync?: unknown }).tryReadAllSync === "function"))) {
          assertInputRequirements(context, operand !== undefined ? [operand] : EMPTY_OPERANDS);
          // Process each single-field chunk before requesting the next one so read
          // failures cannot discard completed records or bypass iterator cleanup.
          if (targetField >= 1) {
            return executeCutFastAsync(context, operand, sepByte, targetField, undefined, undefined, undefined);
          }
          if (operand === undefined) {
            const srcIter = input(context, "-")[Symbol.asyncIterator]() as AsyncIterator<Uint8Array> & {
              tryNextSync?: () => IteratorResult<Uint8Array> | undefined;
            };
            if (typeof srcIter.tryNextSync === "function") {
              let res1: IteratorResult<Uint8Array> | undefined;
              try {
                res1 = srcIter.tryNextSync();
              } catch (error) {
                return diagnostic(context, error).then(RETURN_EXIT_ONE);
              }
              if (res1 !== undefined) {
                if (res1.done) return RESOLVED_EXIT_ZERO;
                const chunk = res1.value;
                let res2: IteratorResult<Uint8Array> | undefined;
                try {
                  res2 = srcIter.tryNextSync();
                } catch (error) {
                  return diagnostic(context, error).then(RETURN_EXIT_ONE);
                }
                if (res2 !== undefined && res2.done && chunk.length < 65536) {
                  const outBuf = new Uint8Array(65536);
                  let outUsed = 0;
                  let start = 0;
                  let separatorOffset = 0;
                  while (start < chunk.length) {
                    let offset = chunk.indexOf(10, start);
                    const hasNewline = offset >= 0;
                    if (!hasNewline) {
                      if (chunk.length - start > bufferLimit) {
                        return diagnostic(context, new FsError("EFBIG", { message: `record length exceeds ${bufferLimit} bytes` })).then(() => ({ exitCode: 1 }));
                      }
                      offset = chunk.length;
                    }
                    context.signal.throwIfAborted();
                    if (separatorOffset <= start) {
                      separatorOffset = chunk.indexOf(sepByte, start);
                      if (separatorOffset < 0) separatorOffset = chunk.length;
                    }
                    let boundary = separatorOffset < offset ? separatorOffset : -1;
                    if (fieldMask !== 0 && boundary >= 0) {
                      let f = 1;
                      let curStart = start;
                      let curBound = boundary;
                      let wroteField = false;
                      while (true) {
                        const curEnd = curBound >= 0 ? curBound : offset;
                        if ((fieldMask & (1 << f)) !== 0) {
                          if (wroteField) outBuf[outUsed++] = sepByte;
                          for (let index = curStart; index < curEnd; index++) outBuf[outUsed++] = chunk[index]!;
                          wroteField = true;
                        }
                        if (curBound < 0 || (fieldMask >>> (f + 1)) === 0) break;
                        curStart = curBound + 1;
                        curBound = curStart <= offset ? chunk.indexOf(sepByte, curStart) : -1;
                        if (curBound >= offset) curBound = -1;
                        f++;
                      }
                      outBuf[outUsed++] = 10;
                    } else {
                      let fStart = start;
                      let fEnd = offset;
                      if (boundary >= 0) {
                        let f = 1;
                        while (f < targetField && boundary >= 0) {
                          fStart = boundary + 1;
                          boundary = fStart <= offset ? chunk.indexOf(sepByte, fStart) : -1;
                          if (boundary >= offset) boundary = -1;
                          f++;
                        }
                        if (f < targetField) {
                          fStart = offset;
                          fEnd = offset;
                        } else {
                          fEnd = boundary < 0 ? offset : boundary;
                        }
                      }
                      for (let index = fStart; index < fEnd; index++) outBuf[outUsed++] = chunk[index]!;
                      outBuf[outUsed++] = 10;
                    }
                    start = offset + 1;
                  }
                  if (outUsed === 0) return RESOLVED_EXIT_ZERO;
                  const p = outputRange(context, outBuf, outUsed);
                  if (isSyncResolved(p)) return RESOLVED_EXIT_ZERO;
                  return p.then(RETURN_EXIT_ZERO);
                }
                return executeCutFastAsync(context, operand, sepByte, targetField, srcIter, chunk, res2);
              }
              return executeCutFastAsync(context, operand, sepByte, targetField, srcIter, undefined, undefined);
            }
          }
          return executeCutFastAsync(context, operand, sepByte, targetField, undefined, undefined, undefined);
        }
      }
      return executeCutGeneral(context);
    }, 1, 1),
  ].map(command => ({ ...command, filesystemRequirements: command.name === "cut" ? inputRequirements : textOutputRequirements }));
}

async function executeCutFastAsync(
  context: CommandContext,
  operand: string | undefined,
  sepByte: number,
  targetField: number,
  existingIter: (AsyncIterator<Uint8Array> & { tryNextSync?: () => IteratorResult<Uint8Array> | undefined }) | undefined,
  initialFirstChunk: Uint8Array | undefined,
  initialSecondRes: IteratorResult<Uint8Array> | undefined,
): Promise<{ exitCode: number }> {
          const outBuf = new Uint8Array(65536);
          let outUsed = 0;
          const flush = (): Promise<void> | undefined => {
            if (outUsed === 0) return;
            const length = outUsed;
            outUsed = 0;
            const p = outputRange(context, outBuf, length);
            return isSyncResolved(p) ? undefined : p;
          };
          const writeFieldSlow = async (chunk: Uint8Array, start: number, end: number): Promise<void> => {
            if (outUsed === outBuf.length) {
              const pending = flush();
              if (pending) await pending;
            }
            while (start < end) {
              const length = Math.min(end - start, outBuf.length - outUsed);
              outBuf.set(chunk.subarray(start, start + length), outUsed);
              start += length;
              outUsed += length;
              if (outUsed === outBuf.length) {
                const pending = flush();
                if (pending) await pending;
              }
            }
            outBuf[outUsed++] = 10;
          };
          const writeField = (chunk: Uint8Array, start: number, end: number): Promise<void> | undefined => {
            if (outUsed + end - start + 1 > outBuf.length) return writeFieldSlow(chunk, start, end);
            for (let index = start; index < end; index++) outBuf[outUsed++] = chunk[index]!;
            outBuf[outUsed++] = 10;
          };
          const partial = new RecordBuffer(bufferLimit);
          let partialLength = 0;
          const retainedFields = sepByte !== 10 && targetField >= 1 && targetField <= 4096 ? targetField : Infinity;
          let remainingFields = retainedFields;
          const retainedFieldEnd = (bytes: Uint8Array, start: number, end: number): number => {
            if (start === end || !Number.isFinite(remainingFields)) return end;
            let cursor = start;
            while (remainingFields > 0) {
              const boundary = bytes.indexOf(sepByte, cursor);
              if (boundary < 0 || boundary >= end) return end;
              cursor = boundary + 1;
              remainingFields--;
            }
            return cursor;
          };
          let done = false;
          let srcIter: (AsyncIterator<Uint8Array> & { tryNextSync?: () => IteratorResult<Uint8Array> | undefined; syncReturn?: () => void }) | undefined;
          try {
            srcIter = existingIter ?? (input(context, operand ?? "-")[Symbol.asyncIterator]() as AsyncIterator<Uint8Array> & {
              tryNextSync?: () => IteratorResult<Uint8Array> | undefined;
            });
            let stepIndex = 0;
            while (true) {
              let res: IteratorResult<Uint8Array>;
              if (stepIndex === 0 && initialFirstChunk !== undefined) {
                stepIndex = 1;
                res = { done: false, value: initialFirstChunk };
              } else if (stepIndex === 1 && initialSecondRes !== undefined) {
                stepIndex = 2;
                res = initialSecondRes;
              } else {
                stepIndex = 2;
                const syncRes = srcIter.tryNextSync?.();
                res = syncRes !== undefined ? syncRes : await srcIter.next();
              }
              if (res.done) { done = true; break; }
              let chunk = res.value;
              if (chunk.length === 0) continue;
              if (partialLength && chunk.includes(10)) {
                if (chunk.length > bufferLimit - partialLength) {
                  throw new FsError("EFBIG", { message: `record length exceeds ${bufferLimit} bytes` });
                }
                // Keep the completing-chunk snapshot without another segment copy.
                chunk = partial.finish(undefined, chunk);
                partialLength = 0;
                remainingFields = retainedFields;
              }
              let start = 0;
              let separatorOffset = 0;
              while (start < chunk.length) {
                const offset = chunk.indexOf(10, start);
                if (offset < 0) break;
                context.signal.throwIfAborted();
                // Reuse the next separator across records that do not contain one.
                if (separatorOffset <= start) {
                  separatorOffset = chunk.indexOf(sepByte, start);
                  if (separatorOffset < 0) separatorOffset = chunk.length;
                }
                let boundary = separatorOffset < offset ? separatorOffset : -1;
                let fStart = start;
                let fEnd = offset;
                if (boundary >= 0) {
                  let f = 1;
                  while (f < targetField && boundary >= 0) {
                    fStart = boundary + 1;
                    boundary = fStart <= offset ? chunk.indexOf(sepByte, fStart) : -1;
                    if (boundary >= offset) boundary = -1;
                    f++;
                  }
                  if (f < targetField) {
                    fStart = offset;
                    fEnd = offset;
                  } else {
                    fEnd = boundary < 0 ? offset : boundary;
                  }
                }
                const pending = writeField(chunk, fStart, fEnd);
                if (pending) await pending;
                start = offset + 1;
              }
              if (start < chunk.length) {
                if (chunk.length - start > bufferLimit - partialLength) {
                  throw new FsError("EFBIG", { message: `record length exceeds ${bufferLimit} bytes` });
                }
                partial.append(chunk, start, retainedFieldEnd(chunk, start, chunk.length));
                partialLength += chunk.length - start;
              }
              // Offer completed records before requesting more upstream input.
              const pending = flush();
              if (pending) await pending;
            }
            if (partial.size) {
              context.signal.throwIfAborted();
              const leftover = partial.finish();
              const offset = leftover.length;
              let boundary = leftover.indexOf(sepByte, 0);
              let fStart = 0;
              let fEnd = offset;
              if (boundary >= 0) {
                let f = 1;
                while (f < targetField && boundary >= 0) {
                  fStart = boundary + 1;
                  boundary = fStart <= offset ? leftover.indexOf(sepByte, fStart) : -1;
                  f++;
                }
                if (f < targetField) {
                  fStart = offset;
                  fEnd = offset;
                } else {
                  fEnd = boundary < 0 ? offset : boundary;
                }
              }
              const pending = writeField(leftover, fStart, fEnd);
              if (pending) await pending;
            }
            const pending = flush();
            if (pending) await pending;
            return { exitCode: 0 };
          } catch (error) {
            const pending = flush();
            if (pending) await pending;
            await diagnostic(context, error);
            return { exitCode: 1 };
          } finally {
            if (!done && srcIter) {
              if (typeof srcIter.syncReturn === "function") srcIter.syncReturn();
              else await srcIter.return?.();
            }
          }
}
