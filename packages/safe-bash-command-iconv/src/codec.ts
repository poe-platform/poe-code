import { reverseTable } from "./reverse-tables.js";
import type { Reader } from "./reader.js";
import { Lifecycle } from "./lifecycle.js";
import type { Encoding, Parsed } from "./options.js";
import { cTransliterations, germanTransliterations, localeTransliterations } from "./transliterations.js";
import { windows1252, latin2, latin9, jis0208, jis0212 } from "./encoding-tables.js";
import * as extended from "./extended-tables.js";
import { multibyteTables, decodeMultibyte, encodeGb18030, type MultibyteEncoding } from "./multibyte.js";
import { decodeShift, encodeShift, finishShift, type ShiftState } from "./stateful.js";

type Decoded = { readonly count: number; readonly value?: number } | { readonly count: number; readonly error: "illegal" | "incomplete" };
export interface ConversionState { swap: boolean }

const LATIN1_DECODED: readonly Decoded[] = Array.from({ length: 256 }, (_, value) => ({ count: 1, value }));
const BYTE_ENCODED: readonly (readonly number[])[] = Array.from({ length: 256 }, (_, value) => [value]);
const singleByteTables: Partial<Record<Encoding, string>> = {
  windows1252, latin2, latin9, cp1251: extended.cp1251, koi8r: extended.koi8r,
  iso8859_3: extended.iso8859_3, iso8859_4: extended.iso8859_4, iso8859_5: extended.iso8859_5,
  iso8859_6: extended.iso8859_6, iso8859_7: extended.iso8859_7, iso8859_8: extended.iso8859_8,
  iso8859_9: extended.iso8859_9, iso8859_10: extended.iso8859_10, iso8859_11: extended.iso8859_11,
  iso8859_13: extended.iso8859_13, iso8859_14: extended.iso8859_14, iso8859_16: extended.iso8859_16,
};

export function decode(input: Uint8Array, offset: number, encoding: Encoding, swap: boolean, shift?: ShiftState): Decoded {
  if (encoding === "utf7" || encoding === "iso2022jp") return decodeShift(input, offset, encoding === "utf7", shift ?? { mode: 0, bits: 0, carry: 0, high: 0 });
  if (Object.hasOwn(multibyteTables, encoding)) return decodeMultibyte(input, offset, encoding as MultibyteEncoding);
  const first = input[offset]!;
  if (encoding === "ascii") return first < 128 ? LATIN1_DECODED[first]! : { count: 1, error: "illegal" };
  if (encoding === "latin1") return LATIN1_DECODED[first]!;
  const table = singleByteTables[encoding];
  if (table) {
    const value = first < 128 ? first : table.charCodeAt(first - 128);
    return value || first === 0 ? { count: 1, value } : { count: 1, error: "illegal" };
  }
  if (encoding === "sjis" || encoding === "eucjp") {
    if (first < 128) return { count: 1, value: encoding === "sjis" && first === 0x5c ? 0xa5 : encoding === "sjis" && first === 0x7e ? 0x203e : first };
    if (encoding === "sjis" && first >= 0xa1 && first <= 0xdf) return { count: 1, value: 0xff61 + first - 0xa1 };
    const count = encoding === "eucjp" && first === 0x8f ? 3 : 2;
    const validLead = encoding === "sjis" ? (first >= 0x81 && first <= 0x9f || first >= 0xe0 && first <= 0xef)
      : first === 0x8e || first === 0x8f || first >= 0xa1 && first <= 0xfe;
    if (!validLead) return { count: 1, error: "illegal" };
    for (let index = 1; index < count; index++) {
      if (offset + index >= input.length) return { count: 0, error: "incomplete" };
      const byte = input[offset + index]!;
      const valid = encoding === "sjis" ? byte >= 0x40 && byte <= 0xfc && byte !== 0x7f
        : byte >= 0xa1 && byte <= (first === 0x8e ? 0xdf : 0xfe);
      if (!valid) return { count: 1, error: "illegal" };
    }
    const second = input[offset + 1]!;
    if (encoding === "eucjp" && first === 0x8e) return { count, value: 0xff61 + second - 0xa1 };
    let row: number, column: number;
    if (encoding === "sjis") {
      row = (first - (first < 0xa0 ? 0x81 : 0xc1)) * 2;
      if (second >= 0x9f) { row++; column = second - 0x9f; }
      else column = second - (second < 0x7f ? 0x40 : 0x41);
    } else {
      row = (count === 3 ? second : first) - 0xa1;
      column = input[offset + count - 1]! - 0xa1;
    }
    const value = (count === 3 ? jis0212 : jis0208).charCodeAt(row * 94 + column);
    return value ? { count, value } : { count: 1, error: "illegal" };
  }
  if (encoding.startsWith("utf32")) {
    if (offset + 3 >= input.length) return { count: 0, error: "incomplete" };
    const big = encoding === "utf32be" || encoding === "utf32" && swap;
    let value = 0;
    for (let index = 0; index < 4; index++) value = value * 256 + input[offset + (big ? index : 3 - index)]!;
    return value > 0x10ffff || value >= 0xd800 && value <= 0xdfff ? { count: 4, error: "illegal" } : { count: 4, value };
  }
  if (encoding === "utf8") {
    if (first < 128) return LATIN1_DECODED[first]!;
    let count = 0, value = 0;
    if (first >= 0xc2 && first < 0xe0) { count = 2; value = first & 0x1f; }
    else if (first >= 0xe0 && first < 0xf0) { count = 3; value = first & 0x0f; }
    else if (first >= 0xf0 && first < 0xf5) { count = 4; value = first & 0x07; }
    else {
      count = 1;
      while (count < 5 && offset + count < input.length && (input[offset + count]! & 0xc0) === 0x80) count++;
      return { count, error: "illegal" };
    }
    for (let index = 1; index < count; index++) {
      if (offset + index >= input.length) return { count: 0, error: "incomplete" };
      const byte = input[offset + index]!;
      if ((byte & 0xc0) !== 0x80) return { count: index, error: "illegal" };
      value = value * 64 + (byte & 0x3f);
    }
    if ((count > 2 && value < 2 ** (5 * count - 4)) || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) return { count, error: "illegal" };
    return { count, value };
  }
  if (offset + 1 >= input.length) return { count: 0, error: "incomplete" };
  const big = encoding === "utf16be" || encoding === "utf16" && swap;
  const word = big ? first * 256 + input[offset + 1]! : first + input[offset + 1]! * 256;
  if (word < 0xd800 || word > 0xdfff) return { count: 2, value: word };
  if (word >= 0xdc00) return { count: 2, error: "illegal" };
  if (offset + 3 >= input.length) return { count: 0, error: "incomplete" };
  const next = big ? input[offset + 2]! * 256 + input[offset + 3]! : input[offset + 2]! + input[offset + 3]! * 256;
  if (next < 0xdc00 || next > 0xdfff) return { count: 2, error: "illegal" };
  return { count: 4, value: 0x10000 + (word - 0xd800) * 1024 + next - 0xdc00 };
}

export function encode(value: number, encoding: Encoding, shift?: ShiftState): readonly number[] | undefined {
  if (value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) return undefined;
  if (encoding === "utf7" || encoding === "iso2022jp") return encodeShift(value, encoding === "utf7", shift ?? { mode: 0, bits: 0, carry: 0, high: 0 });
  if (Object.hasOwn(multibyteTables, encoding)) {
    if (value < (encoding === "euckr" ? 0xa0 : encoding === "big5" ? 0x81 : 128)) return BYTE_ENCODED[value]!;
    if (encoding === "gbk" && value === 0x20ac) return [0x80];
    // Big5 encodes duplicate ideographs using the preferred GNU byte mappings.
    if (encoding === "big5" && value === 0x5341) return [0xa4, 0x51];
    if (encoding === "big5" && value === 0x5345) return [0xa4, 0xca];
    const table = multibyteTables[encoding as MultibyteEncoding];
    const index = reverseTable(table).get(value);
    if (index !== undefined) return [Math.floor(index / 191) + 0x81, index % 191 + 0x40];
    return encoding === "gb18030" ? encodeGb18030(value) : undefined;
  }
  const table = singleByteTables[encoding];
  if (table) {
    if (value < 128) return BYTE_ENCODED[value]!;
    const index = reverseTable(table).get(value);
    return index === undefined ? undefined : [index + 128];
  }
  if (encoding === "sjis" || encoding === "eucjp") {
    if (value < 128) return BYTE_ENCODED[value]!;
    if (value === 0xa5) return [0x5c];
    if (value === 0x203e) return [0x7e];
    if (value >= 0xff61 && value <= 0xff9f) return encoding === "sjis" ? [value - 0xff61 + 0xa1] : [0x8e, value - 0xff61 + 0xa1];
    const index = reverseTable(jis0208).get(value);
    if (index === undefined) {
      if (encoding !== "eucjp") return undefined;
      const supplementary = reverseTable(jis0212).get(value);
      return supplementary !== undefined ? [0x8f, Math.floor(supplementary / 94) + 0xa1, supplementary % 94 + 0xa1] : undefined;
    }
    const row = Math.floor(index / 94), column = index % 94;
    if (encoding === "eucjp") return [row + 0xa1, column + 0xa1];
    return [Math.floor(row / 2) + (row < 62 ? 0x81 : 0xc1), column + (row % 2 ? 0x9f : column < 63 ? 0x40 : 0x41)];
  }
  if (encoding.startsWith("utf32")) {
    const bytes = [value & 255, value >> 8 & 255, value >> 16 & 255, 0];
    return encoding === "utf32be" ? bytes.reverse() : bytes;
  }
  if (encoding === "ascii" || encoding === "latin1") {
    if (value < (encoding === "ascii" ? 128 : 256)) return BYTE_ENCODED[value]!;
    if (value >= 0xe0000 && value <= 0xe007f) return [];
    return undefined;
  }
  if (encoding === "utf8") {
    if (value < 128) return BYTE_ENCODED[value]!;
    let count = 2;
    while (count < 4 && value >= 2 ** (5 * count + 1)) count++;
    const result = new Array<number>(count);
    for (let index = count - 1; index > 0; index--) { result[index] = 0x80 | (value & 0x3f); value = Math.floor(value / 64); }
    result[0] = (256 - 2 ** (8 - count)) | value;
    return result;
  }
  const words = value < 0x10000 ? [value] : [0xd800 + Math.floor((value - 0x10000) / 1024), 0xdc00 + (value - 0x10000) % 1024];
  const result: number[] = [];
  for (const word of words) {
    if (encoding === "utf16be") result.push(word >> 8, word & 255);
    else result.push(word & 255, word >> 8);
  }
  return result;
}

export async function convert(reader: Reader, options: Parsed, state: ConversionState, lifecycle: Lifecycle): Promise<{ status: number; fatal: boolean }> {
  const { budget } = lifecycle;
  const sourceShift: ShiftState = { mode: 0, bits: 0, carry: 0, high: 0 };
  const targetShift: ShiftState = { mode: 0, bits: 0, carry: 0, high: 0 };
  budget.retain(32_768 + 256);
  const buffer = new Uint8Array(32_768);
  const utf16 = options.to.startsWith("utf16");
  const utf8 = options.to === "utf8";
  const big = options.to === "utf16be";
  let used = 0, offset = 0, position = 0, status = 0, batchCount = 0;
  let input: Uint8Array = new Uint8Array();
  let targetSuppressed = false, started = false, firstTargetBatch = true;
  const flush = async (): Promise<void> => {
    if (!used) return;
    budget.retain(used);
    try { await lifecycle.write(buffer.slice(0, used)); }
    finally { budget.retain(-used); }
    used = 0;
  };
  const flushFullOutput = async (): Promise<void> => {
    await flush(); batchCount = 1; targetSuppressed = false; firstTargetBatch = false;
  };
  const append = (bytes: readonly number[], transliterated = false): void | Promise<void> => {
    const recursiveBom = transliterated && firstTargetBatch && options.to === "utf16";
    if (!recursiveBom && bytes.length === 1 && used < buffer.length) {
      buffer[used++] = bytes[0]!;
      return;
    }
    if (buffer.length - used < bytes.length + (recursiveBom ? 2 : 0)) {
      return flushFullOutput().then(() => {
        buffer.set(bytes, used); used += bytes.length;
      });
    }
    if (recursiveBom) { buffer[used++] = 0xff; buffer[used++] = 0xfe; }
    buffer.set(bytes, used); used += bytes.length;
  };
  try {
    const refill = async (): Promise<void> => {
      await flush();
      input = new Uint8Array();
      input = await reader.next(offset);
      position += offset;
      offset = 0;
    };
    await refill();
    const bomSize = options.from === "utf32" ? 4 : options.from === "utf16" ? 2 : 0;
    while (input.length < bomSize && !reader.ended) await refill();
    state.swap = false;
    if (options.from === "utf32" && input.length >= 4) {
      if (input[0] === 0 && input[1] === 0 && input[2] === 0xfe && input[3] === 0xff) { state.swap = true; offset = 4; }
      else if (input[0] === 0xff && input[1] === 0xfe && input[2] === 0 && input[3] === 0) offset = 4;
    }
    if (options.from === "utf16" && input.length >= 2) {
      if (input[0] === 0xfe && input[1] === 0xff) { state.swap = true; offset = 2; }
      else if (input[0] === 0xff && input[1] === 0xfe) offset = 2;
    }
    const asciiDirect = (options.from === "utf8" || options.from === "ascii" || options.from === "latin1")
      && (options.to === "utf8" || options.to === "ascii" || options.to === "latin1");
    // Target failures include shift bytes consumed since the previous scalar,
    // even when reading that scalar spans multiple input buffers.
    let conversionPosition = position + offset;
    while (offset < input.length || !reader.ended) {
      if (offset === input.length) { await refill(); continue; }
      if (asciiDirect && input[offset]! < 128 && used < buffer.length && batchCount < 8160) {
        const maxRun = Math.min(input.length - offset, buffer.length - used, 8160 - batchCount, 256);
        let run = 1;
        while (run < maxRun && input[offset + run]! < 128) run++;
        budget.charge(run * 16);
        { const cp = budget.checkpointWork(); if (cp) await cp; }
        buffer.set(input.subarray(offset, offset + run), used);
        used += run;
        offset += run;
        conversionPosition = position + offset;
        batchCount += run;
        started = true;
        if (batchCount === 8160) {
          batchCount = 0;
          firstTargetBatch = false;
          if (targetSuppressed) {
            status = 1; await flush(); targetSuppressed = false;
          }
        }
        continue;
      }
      budget.charge(16);
      { const cp = budget.checkpointWork(); if (cp) await cp; }
      const decoded = decode(input, offset, options.from, state.swap, sourceShift);
      let error: "illegal" | "incomplete" | undefined;
      if ("error" in decoded) {
        if (decoded.error === "incomplete" && !reader.ended) { await refill(); continue; }
        error = decoded.error;
      }
      else if (decoded.value !== undefined) {
        batchCount++;
        if (buffer.length - used < (utf16 ? 2 : 1)) await flushFullOutput();
        if (!started && options.to === "utf16") { const a = append([0xff, 0xfe]); if (a) await a; }
        if (!started && options.to === "utf32") { const a = append([0xff, 0xfe, 0, 0]); if (a) await a; }
        started = true;
        if (utf16 && decoded.value < 0x10000 && used + 2 <= buffer.length) {
          buffer[used++] = big ? decoded.value >> 8 : decoded.value;
          buffer[used++] = big ? decoded.value : decoded.value >> 8;
        } else if (utf8 && decoded.value < 256) {
          if (decoded.value >= 128) {
            if (buffer.length - used < 2) await flushFullOutput();
            buffer[used++] = 0xc0 | decoded.value >> 6;
            buffer[used++] = 0x80 | decoded.value & 0x3f;
          } else buffer[used++] = decoded.value;
        } else {
          let bytes = encode(decoded.value, options.to, targetShift);
          const transliterated = bytes === undefined && options.transliterate !== false;
          if (transliterated) {
            let replacement = Object.hasOwn(cTransliterations, decoded.value) ? cTransliterations[decoded.value]! : "?";
            if (options.transliterate !== "C") {
              // Locale transliteration is independent of the input/output codeset.
              if (Object.hasOwn(localeTransliterations, decoded.value)) {
                replacement = localeTransliterations[decoded.value]!;
              } else {
                let base = "";
                for (const character of String.fromCodePoint(decoded.value).normalize("NFD")) {
                  const value = character.codePointAt(0)!;
                  if (value >= 0x300 && value <= 0x36f) continue;
                  if (value >= 128) { base = "?"; break; }
                  base += character;
                }
                if (base !== "?") replacement = base;
              }
            }
            if (options.transliterate === "de" && Object.hasOwn(germanTransliterations, decoded.value)) {
              replacement = germanTransliterations[decoded.value]!;
            }
            budget.charge(replacement.length + 1);
            const mutableBytes: number[] = [];
            for (const character of replacement) mutableBytes.push(...encode(character.charCodeAt(0), options.to, targetShift)!);
            bytes = mutableBytes;
          }
          if (bytes === undefined) { error = "illegal"; targetSuppressed = true; }
          else { const a = append(bytes, transliterated); if (a) await a; }
        }
      }
      if (error === "illegal" && options.discard) status = 1;
      else if (error) {
        await flush();
        const errorPosition = "error" in decoded ? position + offset : conversionPosition;
        await lifecycle.diagnostic(error === "illegal" ? `illegal input sequence at position ${errorPosition}` : "incomplete character or shift sequence at end of buffer");
        return { status: 1, fatal: true };
      }
      offset += decoded.count;
      if ("error" in decoded || decoded.value !== undefined) conversionPosition = position + offset;
      if (batchCount === 8160) {
        batchCount = 0;
        firstTargetBatch = false;
        if (targetSuppressed) {
          status = 1; await flush(); targetSuppressed = false;
        }
      }
    }
    if (options.to === "utf7" || options.to === "iso2022jp") {
      const a = append(finishShift(options.to === "utf7", targetShift)); if (a) await a;
    }
    await flush();
    return { status, fatal: false };
  } finally { budget.retain(-32_768 - 256); }
}
