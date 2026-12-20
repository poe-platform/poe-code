/*! Numeric recovery and malformed-command handling adapted from Mozilla PDF.js.
 * Copyright 2017 Mozilla Foundation. Licensed under Apache-2.0.
 * See licenses/PDFJS-APACHE-2.0.txt and THIRD_PARTY_NOTICES.md.
 */
import { CompactPdfNumber } from "./compact-number.js";
import {
  formatPdfNumber,
  type ByteSpan,
  type PdfPixelStorage,
  type PdfStoredBytes
} from "../ast.js";
import { PdfError } from "../errors.js";
import type { PdfFileSource } from "../source.js";

export type CosToken =
  | { readonly kind: "boolean"; readonly value: boolean; readonly span: ByteSpan }
  | { readonly kind: "null"; readonly span: ByteSpan }
  | {
      readonly kind: "number";
      readonly value: number;
      readonly raw: string;
      readonly isInteger: boolean;
      readonly span: ByteSpan;
    }
  | {
      readonly kind: "name";
      readonly decoded: string;
      readonly rawBytes: Uint8Array;
      readonly span: ByteSpan;
    }
  | {
      readonly kind: "string";
      readonly truncated?: true;
      readonly bytes: Uint8Array;
      readonly byteLength?: number;
      readonly storedBytes?: PdfStoredBytes;
      readonly span: ByteSpan;
    }
  | {
      readonly kind: "hex-string";
      readonly truncated?: true;
      readonly bytes: Uint8Array;
      readonly byteLength?: number;
      readonly storedBytes?: PdfStoredBytes;
      readonly span: ByteSpan;
    }
  | { readonly kind: "array-start"; readonly span: ByteSpan }
  | { readonly kind: "array-end"; readonly span: ByteSpan }
  | { readonly kind: "dict-start"; readonly span: ByteSpan }
  | { readonly kind: "dict-end"; readonly span: ByteSpan }
  | { readonly kind: "keyword"; readonly value: string; readonly truncated?: true; readonly span: ByteSpan };

export function isPdfWhitespace(byte: number): boolean {
  return (
    byte === 0x00 ||
    byte === 0x09 ||
    byte === 0x0a ||
    byte === 0x0c ||
    byte === 0x0d ||
    byte === 0x20
  );
}

export function isPdfDelimiter(byte: number): boolean {
  return (
    byte === 0x28 ||
    byte === 0x29 ||
    byte === 0x3c ||
    byte === 0x3e ||
    byte === 0x5b ||
    byte === 0x5d ||
    byte === 0x7b ||
    byte === 0x7d ||
    byte === 0x2f ||
    byte === 0x25
  );
}

function hexValue(byte: number): number {
  if (byte >= 0x30 && byte <= 0x39) return byte - 0x30;
  if (byte >= 0x41 && byte <= 0x46) return byte - 0x41 + 10;
  if (byte >= 0x61 && byte <= 0x66) return byte - 0x61 + 10;
  return -1;
}

// Each non-streaming decode resets UTF-8/BOM state between PDF names.
const nameDecoder = new TextDecoder("utf-8", { fatal: false });

type LexWork<T> = Generator<number | Uint8Array, T, Uint8Array>;
type StringMode = "buffer" | "count" | "stream";

/** The same escape grammar can collect, measure, or emit decoded bytes. */
class StringOutput {
  length = 0;
  private readonly values: number[] | undefined;
  private readonly chunk: Uint8Array | undefined;
  private used = 0;
  private sent = 0;
  constructor(
    private readonly mode: StringMode,
    private readonly maximum: number,
    private readonly label: string,
    private readonly admit?: (bytes: number) => void
  ) {
    if (mode === "buffer") this.values = [];
    if (mode !== "buffer") this.chunk = new Uint8Array(4096);
  }
  append(value: number): Uint8Array | undefined {
    if (this.length >= this.maximum)
      throw new PdfError("E_LIMIT", `PDF ${this.label} string exceeds maximum byte length`);
    this.length++;
    if (this.values) {
      this.admit?.(32);
      this.values.push(value);
    } else if (this.mode === "count") {
      // Keep a bounded decoded prefix during measurement. Small strings can
      // be published directly; long strings still replay into fixed chunks.
      if (this.length <= this.chunk!.length) this.chunk![this.length - 1] = value;
    } else if (this.chunk) {
      this.chunk[this.used++] = value;
      if (this.used === this.chunk.length) {
        this.sent += this.used;
        this.used = 0;
        return this.chunk;
      }
    }
  }
  truncate(length: number): void {
    this.length = length;
    if (this.values) this.values.length = length;
    this.used = Math.max(0, length - this.sent);
  }
  *finish(): LexWork<Uint8Array> {
    if (this.mode === "count") return this.length <= this.chunk!.length
      ? this.chunk!.subarray(0, this.length) : new Uint8Array();
    if (this.chunk && this.used) yield this.chunk.subarray(0, this.used);
    return this.values ? Uint8Array.from(this.values) : new Uint8Array();
  }
}

/** One grammar for buffered and retained-range input. It suspends only on a
 * missing input window, never once per byte on the asynchronous path. */
class CosLexerState {
  private window: Uint8Array;
  private windowStart = 0;
  pos: number;
  readonly end: number;
  readonly maxTokenBytes: number;
  private readonly keywordLimit: number;

  constructor(
    bytes: Uint8Array,
    start = 0,
    end = bytes.length,
    maxTokenBytes = Infinity,
    readonly knownCommands?: ReadonlySet<string>,
    private readonly onTokenAllocation?: (bytes: number) => void,
    public stringMode: StringMode = "buffer",
    private readonly compactNumbers = false,
    compactKeywords = false,
    private readonly onScratchAllocation = onTokenAllocation
  ) {
    this.window = bytes;
    this.pos = start;
    this.end = end;
    this.maxTokenBytes = maxTokenBytes;
    let keywordLimit = compactKeywords ? 64 : Infinity;
    if(compactKeywords)for(const command of knownCommands ?? [])keywordLimit=Math.max(keywordLimit,command.length);
    this.keywordLimit=keywordLimit;
  }

  clearWindow(): void { this.window = new Uint8Array(0); }

  replayString(start: number, end: number): CosLexerState {
    // Reuse the already checked window for the second pass. Longer strings
    // still fetch missing ranges through the retained source's revision checks.
    const replay = new CosLexerState(this.window, start, end, this.maxTokenBytes, undefined, undefined, "stream");
    replay.windowStart = this.windowStart;
    return replay;
  }

  private *byte(position: number): LexWork<number | undefined> {
    if (position < 0 || position >= this.end) return undefined;
    if (position < this.windowStart || position >= this.windowStart + this.window.length) {
      const bytes = yield position;
      if (bytes.length === 0) throw new PdfError("E_PARSE", "Unexpected EOF in PDF token");
      this.window = bytes;
      this.windowStart = position;
    }
    return this.window[position - this.windowStart];
  }

  private *spanBytes(start: number, end: number): LexWork<Uint8Array> {
    const result = new Uint8Array(end - start);
    for (let i = start; i < end; i++) result[i - start] = (yield* this.byte(i))!;
    return result;
  }

  get offset(): number {
    return this.pos;
  }

  set offset(value: number) {
    this.pos = value;
  }

  *skipWhitespaceAndCommentsSteps(): LexWork<void> {
    while (this.pos < this.end) {
      const b = this.window[this.pos - this.windowStart] ?? (yield* this.byte(this.pos))!;
      if (isPdfWhitespace(b)) {
        this.pos++;
      } else if (b === 0x25) {
        this.pos++;
        while (this.pos < this.end) {
          const c = this.window[this.pos - this.windowStart] ?? (yield* this.byte(this.pos))!;
          if (c === 0x0a || c === 0x0d) break;
          this.pos++;
        }
      } else {
        break;
      }
    }
  }

  *readXrefLineEndSteps(): LexWork<void> {
    // Classic xref records are lines, unlike ordinary PDF tokens where NUL is
    // whitespace. Do not skip comments or cross a missing line ending here.
    let byte = yield* this.byte(this.pos);
    while (byte === 32 || byte === 9) byte = yield* this.byte(++this.pos);
    if (byte !== 10 && byte !== 13) throw new PdfError("E_PARSE", "Missing line ending in xref table");
    this.pos++;
    if (byte === 13 && (yield* this.byte(this.pos)) === 10) this.pos++;
  }

  /** Resident operands return directly; only the grammar needing reads or
   * decoded output creates resumable work. Both callers share this dispatch. */
  nextTokenWork(): CosToken | undefined | LexWork<CosToken | undefined> {
    // Ordinary separators are already resident. Only comments and missing
    // windows need the resumable scanner.
    let first = this.window[this.pos - this.windowStart];
    while (this.pos < this.end && first !== undefined && isPdfWhitespace(first)) {
      first = this.window[++this.pos - this.windowStart];
    }
    if (this.pos < this.end && (first === undefined || first === 0x25))
      return this.readTokenWindow();
    if (this.pos >= this.end) return undefined;

    const start = this.pos;
    const b = first!;

    if (b === 0x5b) {
      this.pos++;
      return { kind: "array-start", span: { start, end: this.pos } };
    }
    if (b === 0x5d) {
      this.pos++;
      return { kind: "array-end", span: { start, end: this.pos } };
    }
    if (b === 0x28) return this.readLiteralString();
    if (b === 0x2f) return this.readName();
    if ((b >= 0x30 && b <= 0x39) || b === 0x2b || b === 0x2d || b === 0x2e)
      return this.readResidentNumber() ?? this.readNumber();
    if (b === 0x29) {
      this.pos++;
      throw new PdfError("E_PARSE", "Unexpected closing parenthesis in PDF token");
    }
    return this.readKeywordOrDelimiter(b);
  }

  private *readTokenWindow(): LexWork<CosToken | undefined> {
    yield* this.skipWhitespaceAndCommentsSteps();
    const token = this.nextTokenWork();
    return token && "next" in token ? yield* token : token;
  }

  private *readKeywordOrDelimiter(b: number): LexWork<CosToken> {
    const start = this.pos;
    if (b === 0x3c) {
      if (this.pos + 1 < this.end && (yield* this.byte(this.pos + 1)) === 0x3c) {
        this.pos += 2;
        return { kind: "dict-start", span: { start, end: this.pos } };
      }
      return yield* this.readHexString();
    }
    if (b === 0x3e) {
      if (this.pos + 1 < this.end && (yield* this.byte(this.pos + 1)) === 0x3e) {
        this.pos += 2;
        return { kind: "dict-end", span: { start, end: this.pos } };
      }
      this.pos++;
      return { kind: "keyword", value: ">", span: { start, end: this.pos } };
    }
    if (
      b === 0x7b ||
      b === 0x7d ||
      ((b < 0x20 || b > 0x7f) &&
        (yield* this.byte(start + 1))! >= 0x20 &&
        (yield* this.byte(start + 1))! <= 0x7f)
    ) {
      this.pos++;
      return { kind: "keyword", value: String.fromCharCode(b), span: { start, end: this.pos } };
    }

    let raw = "", truncated = false;
    while (this.pos < this.end) {
      // Only suspend for a new source window, not for every cached token byte.
      const cur = this.window[this.pos - this.windowStart] ?? (yield* this.byte(this.pos))!;
      if (isPdfWhitespace(cur) || isPdfDelimiter(cur)) break;
      if(!truncated){
        this.onTokenAllocation?.(32);
        const next = raw + String.fromCharCode(cur);
        if (this.knownCommands?.has(raw) && !this.knownCommands.has(next)) break;
        if(next.length>this.keywordLimit)truncated=true;
        else raw=next;
      }
      this.pos++;
      if (this.pos - start > this.maxTokenBytes) {
        throw new PdfError("E_LIMIT", "PDF token exceeds maximum byte length");
      }
    }

    const span: ByteSpan = { start, end: this.pos };

    if (raw === "true") return { kind: "boolean", value: true, span };
    if (raw === "false") return { kind: "boolean", value: false, span };
    if (raw === "null") return { kind: "null", span };

    // The extra marker makes this longer than every recognized command, so a
    // shortened unknown keyword cannot accidentally become a known one.
    return { kind: "keyword", value: truncated ? raw + "…" : raw, ...(truncated ? {truncated:true as const} : {}), span };
  }

  /** Common short operands already fit in the checked input window. Keep
   * boundary reads, long spellings and malformed-number recovery on the parser
   * below, without creating its generator and normalizer for every operand. */
  private readResidentNumber(): CosToken | undefined {
    const start = this.pos;
    const end = Math.min(this.end, this.windowStart + this.window.length, start + 64);
    let at = start, digits = 0, decimal = false;
    const first = this.window[at - this.windowStart];
    if (first === 0x2b || first === 0x2d) at++;
    for (; at < end; at++) {
      const byte = this.window[at - this.windowStart]!;
      if (byte >= 0x30 && byte <= 0x39) digits++;
      else if (byte === 0x2e && !decimal) decimal = true;
      else {
        if (byte === 0x65 || byte === 0x45 || byte === 0x2d) return undefined;
        break;
      }
    }
    if (!digits || (at === end && at !== this.end)) return undefined;
    if (this.compactNumbers) this.onScratchAllocation?.(16384);
    let raw = "";
    while (this.pos < at) {
      if (!this.compactNumbers) this.onTokenAllocation?.(32);
      raw += String.fromCharCode(this.window[this.pos - this.windowStart]!);
      if (++this.pos - start > this.maxTokenBytes)
        throw new PdfError("E_LIMIT", "PDF token exceeds maximum byte length");
    }
    if (this.compactNumbers) this.onTokenAllocation?.(2 * (at - start));
    const value = Number(raw);
    return { kind: "number", value, raw, isInteger: Number.isInteger(value) && !decimal, span: { start, end: at } };
  }

  private *readNumber(): LexWork<CosToken> {
    const start = this.pos;
    if (this.compactNumbers) this.onScratchAllocation?.(16384);
    const compact = this.compactNumbers ? new CompactPdfNumber() : undefined;
    const advance = (character?: number) => {
      if(!compact)this.onTokenAllocation?.(32);
      if (character !== undefined) {if(compact)compact.append(character);else normalized += String.fromCharCode(character);}
      this.pos++;
      if (this.pos - start > this.maxTokenBytes) {
        throw new PdfError("E_LIMIT", "PDF token exceeds maximum byte length");
      }
    };
    let normalized = "";
    let decimal = false;
    let exponent = false;
    let byte = this.window[this.pos - this.windowStart] ?? (yield* this.byte(this.pos));
    if (byte === 0x2d || byte === 0x2b) {
      const sign = byte;
      advance(sign);
      byte = this.pos < this.end ? this.window[this.pos - this.windowStart] ?? (yield* this.byte(this.pos)) : undefined;
      if (sign === 0x2d && byte === 0x2d) {
        advance();
        byte = this.pos < this.end ? this.window[this.pos - this.windowStart] ?? (yield* this.byte(this.pos)) : undefined;
      }
    }
    while (byte === 0x0a || byte === 0x0d) {
      advance();
      byte = this.pos < this.end ? this.window[this.pos - this.windowStart] ?? (yield* this.byte(this.pos)) : undefined;
    }
    if (byte === 0x2e) {
      decimal = true;
      advance(0x2e);
      byte = this.pos < this.end ? this.window[this.pos - this.windowStart] ?? (yield* this.byte(this.pos)) : undefined;
    }
    const digit = byte ?? -1;
    if (digit < 0x30 || digit > 0x39) {
      if (digit === -1 || isPdfWhitespace(digit) || digit === 0x28 || digit === 0x3c) {
        return {
          kind: "number",
          value: 0,
          raw: "0",
          isInteger: true,
          span: { start, end: this.pos }
        };
      }
      throw new PdfError("E_PARSE", "Invalid PDF number prefix");
    }
    while (this.pos < this.end) {
      byte = this.window[this.pos - this.windowStart] ?? (yield* this.byte(this.pos))!;
      if (byte >= 0x30 && byte <= 0x39) {
        advance(byte);
      } else if (byte === 0x2e && !decimal) {
        decimal = true;
        advance(0x2e);
      } else if (byte === 0x2d) {
        advance();
      } else {
        break;
      }
    }
    // Retain existing exponent compatibility without consuming the E of ET.
    if (this.pos < this.end && (byte === 0x65 || byte === 0x45)) {
      let next = this.pos + 1;
      if ((yield* this.byte(next)) === 0x2b || (yield* this.byte(next)) === 0x2d) next++;
      if (
        next < this.end &&
        (yield* this.byte(next))! >= 0x30 &&
        (yield* this.byte(next))! <= 0x39
      ) {
        exponent = true;
        while (this.pos < next) {
          advance((yield* this.byte(this.pos))!);
        }
        while (
          this.pos < this.end &&
          (yield* this.byte(this.pos))! >= 0x30 &&
          (yield* this.byte(this.pos))! <= 0x39
        ) {
          advance((yield* this.byte(this.pos))!);
        }
      }
    }
    if (compact) {
      this.onTokenAllocation?.(2 * Math.min(2048, this.pos - start) + 128);
      normalized = compact.spelling;
    }
    const value = Number(normalized);
    if (!Number.isFinite(value)) {
      throw new PdfError("E_CAPABILITY", `Non-finite PDF number: ${normalized}`);
    }
    return {
      kind: "number",
      value,
      raw: exponent ? formatPdfNumber(value) : compact?.shortened
        ? `${Object.is(value,-0)?"-0":formatPdfNumber(value)}${decimal && Number.isInteger(value)?".0":""}` : normalized,
      isInteger: Number.isInteger(value) && !decimal && !exponent,
      span: { start, end: this.pos }
    };
  }

  private readName(): CosToken | LexWork<CosToken> {
    const start = this.pos;
    this.pos++;
    // Resident ASCII names need no numeric accumulation array or UTF-8 decode.
    // Escapes, non-ASCII bytes and window crossings share the fallback below.
    const begin = this.pos - this.windowStart;
    const end = Math.min(this.end, this.windowStart + this.window.length);
    let ascii = "";
    while (this.pos < end) {
      const b = this.window[this.pos - this.windowStart]!;
      if (b === 0x23 || b > 0x7f || isPdfWhitespace(b) || isPdfDelimiter(b)) break;
      if (this.pos - start + 1 > this.maxTokenBytes)
        throw new PdfError("E_LIMIT", "PDF name token exceeds maximum byte length");
      this.onTokenAllocation?.(32);
      ascii += String.fromCharCode(b);
      this.pos++;
    }
    const next = this.window[this.pos - this.windowStart];
    if (this.pos === this.end || (next !== undefined && (isPdfWhitespace(next) || isPdfDelimiter(next)))) {
      const rawBytes = new Uint8Array(this.pos - this.windowStart - begin);
      for (let i = 0; i < rawBytes.length; i++) rawBytes[i] = this.window[begin + i]!;
      return { kind: "name", decoded: ascii, rawBytes, span: { start, end: this.pos } };
    }
    const decodedBytes = Array.from(this.window.subarray(begin, this.pos - this.windowStart));
    return this.readNameRemainder(start, decodedBytes);
  }

  private *readNameRemainder(start: number, decodedBytes: number[]): LexWork<CosToken> {
    while (this.pos < this.end) {
      const b = this.window[this.pos - this.windowStart] ?? (yield* this.byte(this.pos))!;
      if (isPdfWhitespace(b) || isPdfDelimiter(b)) break;
      if (b === 0x23 && this.pos + 2 < this.end) {
        const h1 = hexValue(this.window[this.pos + 1 - this.windowStart] ?? (yield* this.byte(this.pos + 1))!);
        const h2 = hexValue(this.window[this.pos + 2 - this.windowStart] ?? (yield* this.byte(this.pos + 2))!);
        if (h1 >= 0 && h2 >= 0) {
          if (this.pos - start + 3 > this.maxTokenBytes)
            throw new PdfError("E_LIMIT", "PDF name token exceeds maximum byte length");
          this.onTokenAllocation?.(96);
          decodedBytes.push((h1 << 4) | h2);
          this.pos += 3;
          continue;
        }
      }
      if (this.pos - start + 1 > this.maxTokenBytes)
        throw new PdfError("E_LIMIT", "PDF name token exceeds maximum byte length");
      this.onTokenAllocation?.(32);
      decodedBytes.push(b);
      this.pos++;
    }

    const rawBytes = Uint8Array.from(decodedBytes);
    const decoded = nameDecoder.decode(rawBytes);
    return {
      kind: "name",
      decoded,
      rawBytes,
      span: { start, end: this.pos }
    };
  }

  private *readHexString(): LexWork<CosToken> {
    const start = this.pos++;
    const out = new StringOutput(
      this.stringMode,
      this.maxTokenBytes,
      "hex",
      this.onTokenAllocation
    );
    let high = -1, closed = false;
    while (this.pos < this.end) {
      const at = this.pos++;
      const b = this.window[at - this.windowStart] ?? (yield* this.byte(at))!;
      if (b === 0x3e) { closed = true; break; }
      if (isPdfWhitespace(b)) continue;
      const h = hexValue(b);
      if (h < 0) continue;
      if (out.length >= this.maxTokenBytes)
        throw new PdfError("E_LIMIT", "PDF hex string exceeds maximum byte length");
      if (high < 0) high = h;
      else {
        const chunk = out.append((high << 4) | h);
        if (chunk) yield chunk;
        high = -1;
      }
    }
    if (high >= 0) {
      const chunk = out.append(high << 4);
      if (chunk) yield chunk;
    }
    return {
      kind: "hex-string",
      ...(!closed ? { truncated: true as const } : {}),
      bytes: yield* out.finish(),
      ...(this.stringMode === "buffer" ? {} : { byteLength: out.length }),
      span: { start, end: this.pos }
    };
  }

  private readLiteralString(): CosToken | LexWork<CosToken> {
    const start = this.pos;
    this.pos++;
    // Plain resident strings can be copied directly. Bound the lookahead by
    // the retained-string prefix; escapes and longer strings use the grammar below.
    if (this.stringMode !== "stream") {
      const end = Math.min(this.end, this.windowStart + this.window.length, this.pos + 4097);
      for (let at = this.pos; at < end; at++) {
        const byte = this.window[at - this.windowStart]!;
        if (byte === 0x28 || byte === 0x5c || byte === 0x0d) break;
        if (byte !== 0x29) continue;
        const length = at - this.pos;
        if (length > this.maxTokenBytes) break;
        if (this.stringMode === "buffer")
          while (this.pos < at) { this.pos++; this.onTokenAllocation?.(32); }
        const bytes = new Uint8Array(length);
        bytes.set(this.window.subarray(start + 1 - this.windowStart, at - this.windowStart));
        this.pos = at + 1;
        return { kind: "string", bytes,
          ...(this.stringMode === "buffer" ? {} : { byteLength: length }),
          span: { start, end: this.pos } };
      }
    }
    return this.readLiteralStringRemainder(start);
  }

  private *readLiteralStringRemainder(start: number): LexWork<CosToken> {
    let depth = 1;
    let recovery: { offset: number; length: number } | undefined;
    const out = new StringOutput(
      this.stringMode,
      this.maxTokenBytes,
      "literal",
      this.onTokenAllocation
    );

    while (this.pos < this.end && depth > 0) {
      const at = this.pos++;
      const b = this.window[at - this.windowStart] ?? (yield* this.byte(at))!;
      let output: number | undefined;
      if (b === 0x5c) {
        if (this.pos >= this.end) break;
        const at = this.pos++;
        const esc = this.window[at - this.windowStart] ?? (yield* this.byte(at))!;
        if (esc === 0x6e) output = 0x0a;
        else if (esc === 0x72) output = 0x0d;
        else if (esc === 0x74) output = 0x09;
        else if (esc === 0x62) output = 0x08;
        else if (esc === 0x66) output = 0x0c;
        else if (esc === 0x28) output = 0x28;
        else if (esc === 0x29) output = 0x29;
        else if (esc === 0x5c) output = 0x5c;
        else if (esc === 0x0d) {
          if (this.pos < this.end && (yield* this.byte(this.pos)) === 0x0a) this.pos++;
        } else if (esc === 0x0a) {
          // line continuation
        } else if (esc >= 0x30 && esc <= 0x37) {
          let oct = esc - 0x30;
          for (let digits = 1; digits < 3 && this.pos < this.end; digits++) {
            const digit = this.window[this.pos - this.windowStart] ?? (yield* this.byte(this.pos))!;
            if (digit < 0x30 || digit > 0x37) break;
            oct = (oct << 3) | (digit - 0x30);
            this.pos++;
          }
          output = oct & 0xff;
        } else {
          output = esc;
        }
      } else if (b === 0x28) {
        depth++;
        output = b;
      } else if (b === 0x29) {
        depth--;
        if (depth > 0) {
          // PDFBox BaseParser.checkForEndOfString identifies a dictionary
          // boundary after an unmatched close. Defer recovery until EOF so
          // balanced multiline strings retain their literal contents.
          const next = yield* this.byte(this.pos);
          const afterLine =
            next === 0x0d && (yield* this.byte(this.pos + 1)) === 0x0a
              ? this.pos + 2
              : this.pos + 1;
          const delimiter = yield* this.byte(afterLine);
          if (
            !recovery &&
            this.pos + 2 < this.end &&
            (next === 0x0a || next === 0x0d) &&
            (delimiter === 0x2f || delimiter === 0x3e)
          ) {
            recovery = { offset: this.pos, length: out.length };
          }
          output = b;
        }
      } else if (b === 0x0d) {
        if (this.pos < this.end && (yield* this.byte(this.pos)) === 0x0a) this.pos++;
        output = 0x0a;
      } else {
        output = b;
      }
      if (output !== undefined) {
        const chunk = out.append(output);
        if (chunk) yield chunk;
      }
    }

    if (depth > 0 && recovery) {
      this.pos = recovery.offset;
      out.truncate(recovery.length);
    }
    return {
      kind: "string",
      ...(depth > 0 ? { truncated: true as const } : {}),
      bytes: yield* out.finish(),
      ...(this.stringMode === "buffer" ? {} : { byteLength: out.length }),
      span: { start, end: this.pos }
    };
  }
}

/** Buffered convenience lexer; the shared grammar never suspends for this input. */
export class CosByteLexer extends CosLexerState {
  constructor(
    readonly bytes: Uint8Array,
    start = 0,
    end = bytes.length,
    maxTokenBytes = Infinity,
    knownCommands?: ReadonlySet<string>,
    private readonly admit?: (bytes: number) => void
  ) {
    super(bytes, start, end, maxTokenBytes, knownCommands, admit);
  }

  nextToken(): CosToken | undefined {
    this.admit?.(256);
    const token = this.nextTokenWork();
    if (!token || !("next" in token)) return token;
    const step = token.next();
    if (!step.done) throw new PdfError("E_PARSE", "PDF lexer requested bytes outside its buffer");
    return step.value;
  }

  readXrefLineEnd(): void {
    const step = this.readXrefLineEndSteps().next();
    if (!step.done) throw new PdfError("E_PARSE", "PDF lexer requested bytes outside its buffer");
  }

  skipWhitespaceAndComments(): void {
    const step = this.skipWhitespaceAndCommentsSteps().next();
    if (!step.done) throw new PdfError("E_PARSE", "PDF lexer requested bytes outside its buffer");
  }
}

export interface CosRangeLexerOptions {
  /** Retain only a prefix of unknown keywords, marking them truncated. */
  readonly compactKeywords?: boolean;
  /** Canonicalize number spellings longer than 2048 characters with bounded scratch. */
  readonly compactNumbers?: boolean;
  readonly onBackingError?: (error: unknown) => void;
  /** Decoded string payloads use caller-owned backing instead of token arrays. */
  readonly stringStorage?: PdfPixelStorage;
  /** Admit incremental token scratch and returned byte/string storage before growth. */
  readonly onTokenAllocation?: (bytes: number) => void;
  readonly start?: number;
  readonly end?: number;
  /** Decoded string / encoded name and number budget; independent of the input range cache. */
  readonly maxTokenBytes?: number;
  readonly knownCommands?: ReadonlySet<string>;
  readonly signal?: AbortSignal;
}

/** Pull tokens from a caller-owned retained source. Resident input is one source
 * chunk plus the source cache; the active token and returned tokens are additional.
 * The caller retains responsibility for closing the source. */
export class CosRangeLexer {
  private readonly state: CosLexerState;
  private readAhead = 4096;
  private active = false;
  private readonly signal: AbortSignal | undefined;
  private stringStorage: PdfPixelStorage | undefined;
  private storageAdmitted = false;
  private releaseWindow: (() => void) | undefined;
  private releaseStorage: (() => void) | undefined;
  private closed = false;
  private releaseScratch: (() => void) | undefined;
  private scratchAdmitted = false;
  private readonly onTokenAllocation: ((bytes: number) => void) | undefined;
  private readonly onBackingError: ((error: unknown) => void) | undefined;
  private readonly tokenAllocations = new WeakMap<CosToken, number>();
  private retainedBytes = 0;

  constructor(
    private readonly source: Pick<PdfFileSource, "size" | "chunkBytes" | "read"> & Partial<Pick<PdfFileSource, "retainMemory" | "releaseMemory" | "memoryBudget">>,
    options: CosRangeLexerOptions = {}
  ) {
    const start = options.start ?? 0;
    const end = options.end ?? source.size;
    const maximum = options.maxTokenBytes ?? Infinity;
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end < start ||
      end > source.size
    ) {
      throw new RangeError("Invalid PDF lexer range");
    }
    if (maximum !== Infinity && (!Number.isSafeInteger(maximum) || maximum < 0))
      throw new RangeError("Invalid PDF token byte budget");
    const admit = (bytes: number) => { this.retainMemory(bytes); options.onTokenAllocation?.(bytes); };
    this.state = new CosLexerState(
      new Uint8Array(0),
      start,
      end,
      maximum,
      options.knownCommands,
      admit,
      options.stringStorage ? "count" : "buffer",
      options.compactNumbers,
      options.compactKeywords,
      bytes => {
        if (!this.scratchAdmitted) {
          this.releaseScratch = source.memoryBudget?.reserve(bytes);
          this.scratchAdmitted = true;
        }
        options.onTokenAllocation?.(bytes);
      }
    );
    this.onTokenAllocation = options.onTokenAllocation;
    this.onBackingError = options.onBackingError;
    this.setStringStorage(options.stringStorage);
    this.signal = options.signal;
  }

  private retainMemory(bytes: number): void {
    this.source.retainMemory?.(bytes);
    if (this.source.retainMemory && this.source.releaseMemory) this.retainedBytes += bytes;
  }

  get retainedMemory(): number { return this.retainedBytes; }

  /** Transfer token admission to its parser node, including lookahead tokens. */
  takeTokenMemory(token: CosToken): number {
    const bytes = this.tokenAllocations.get(token) ?? 0;
    this.tokenAllocations.delete(token);
    return bytes;
  }

  releaseMemory(bytes: number): void {
    if (!bytes) return;
    this.source.releaseMemory?.(bytes);
    this.retainedBytes -= bytes;
  }

  private finishToken(token: CosToken | undefined, start: number): CosToken | undefined {
    const bytes = this.retainedBytes - start;
    if (token && bytes) this.tokenAllocations.set(token, bytes);
    else if (!token) this.releaseMemory(bytes);
    this.active = false;
    return token;
  }

  /** Select backing before the next token; other token kinds remain unchanged. */
  setStringStorage(storage: PdfPixelStorage | undefined): void {
    if (this.closed) throw new PdfError("E_CAPABILITY", "PDF lexer is closed");
    if (this.active) throw new Error("PDF lexer operation is pending");
    if (storage && !this.storageAdmitted) {
      this.onTokenAllocation?.(16384);
      this.releaseStorage = this.source.memoryBudget?.reserve(16384);
      this.storageAdmitted = true;
    }
    this.stringStorage = storage;
    this.state.stringMode = storage ? "count" : "buffer";
  }

  /** Retire private windows and replay scratch; returned tokens remain source-owned. */
  close(): void {
    if (this.active) throw new Error("PDF lexer operation is pending");
    this.closed = true;
    this.state.clearWindow();
    this.releaseWindow?.();
    this.releaseWindow = undefined;
    this.releaseStorage?.();
    this.releaseStorage = undefined;
    this.releaseScratch?.();
    this.releaseScratch = undefined;
  }

  get offset(): number {
    return this.state.offset;
  }
  set offset(value: number) {
    if (this.active) throw new Error("PDF lexer operation is pending");
    if (!Number.isSafeInteger(value) || value < 0 || value > this.state.end)
      throw new RangeError("Invalid PDF lexer offset");
    this.state.offset = value;
  }

  private run<T extends CosToken | void>(work: LexWork<T> | T, emit?: (bytes: Uint8Array) => Promise<void>): T | Promise<T> {
    if (this.closed) throw new PdfError("E_CAPABILITY", "PDF lexer is closed");
    this.signal?.throwIfAborted();
    if (!work || !("next" in work)) return work;
    const step = work.next();
    // Most tokens fit the current window. Enter the async driver only when
    // grammar work actually requests source bytes or stored-string output.
    return step.done ? step.value : this.resume(work, step, emit);
  }

  private async resume<T>(work: LexWork<T>, step: IteratorResult<number | Uint8Array, T>, emit?: (bytes: Uint8Array) => Promise<void>): Promise<T> {
    let reads = 0;
    try {
      while (!step.done) {
        let bytes: Uint8Array;
        if (typeof step.value === "number") {
          // Indexed values often end within a few tokens. Avoid copying a full
          // source chunk for each lookup; sustained scans use full chunks.
          // Stop at the source page boundary so read-ahead cannot evict the
          // prefix that a bounded keyword probe is about to inspect.
          const length = Math.min(this.readAhead, this.source.chunkBytes - step.value % this.source.chunkBytes, this.state.end - step.value);
          const release = this.source.memoryBudget?.reserve(length);
          try { bytes = await this.source.read(step.value, length, this.signal); }
          catch (error) { release?.(); throw error; }
          this.releaseWindow?.();
          this.releaseWindow = release;
          this.readAhead = this.source.chunkBytes;
        } else {
          if (!emit) throw new Error("Unexpected streamed PDF token");
          await emit(step.value);
          bytes = new Uint8Array();
        }
        this.signal?.throwIfAborted();
        if (++reads % 64 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
        this.signal?.throwIfAborted();
        step = work.next(bytes);
      }
      return step.value;
    } finally {
      work.return(undefined as T);
    }
  }

  async readXrefLineEnd(): Promise<void> {
    if (this.active) throw new Error("PDF lexer operation is pending");
    this.active = true;
    try {
      await this.run(this.state.readXrefLineEndSteps());
    } finally {
      this.active = false;
    }
  }

  /** Resident tokens need no async turn; reads and stored strings keep the cursor
   * locked until complete. Errors remain promise rejections on both paths. */
  nextToken(): CosToken | undefined | Promise<CosToken | undefined> {
    if (this.closed) return Promise.reject(new PdfError("E_CAPABILITY", "PDF lexer is closed"));
    if (this.active) return Promise.reject(new Error("PDF lexer operation is pending"));
    this.active = true;
    const start = this.retainedBytes;
    try {
      // Covers the token, AST node/container and edit-copy bookkeeping.
      this.retainMemory(256);
      this.signal?.throwIfAborted();
      const token = this.run(this.state.nextTokenWork());
      if (token instanceof Promise) return token.then(value => this.storeToken(value)).then(value => this.finishToken(value, start), error => {
        this.active = false;
        throw error;
      });
      if (this.stringStorage && token && (token.kind === "string" || token.kind === "hex-string"))
        return this.storeToken(token).then(value => this.finishToken(value, start));
      return this.finishToken(token, start);
    } catch (error) {
      this.active = false;
      return Promise.reject(error);
    }
  }

  private async storeToken(token: CosToken | undefined): Promise<CosToken | undefined> {
    try {
      const storage = this.stringStorage;
      if (!storage || !token || (token.kind !== "string" && token.kind !== "hex-string"))
        return token;
      const length = token.byteLength!;
      let position: number;
      try { position = storage.allocate(length); }
      catch (error) { this.onBackingError?.(error); throw error; }
      if (
        !Number.isSafeInteger(position) ||
        position < 0 ||
        !Number.isSafeInteger(position + length)
      )
        throw new RangeError("Invalid stored PDF string allocation");
      let written = 0;
      const write = async (bytes: Uint8Array) => {
        // Malformed recovery selects a decoded prefix. The measuring pass defines
        // that prefix even when its raw closing parenthesis remains unmatched.
        const count = Math.min(bytes.length, length - written);
        if (count) {
          try {
            await storage.write(position + written, bytes.slice(0, count), this.signal ? { signal: this.signal } : undefined);
          } catch (error) { this.onBackingError?.(error); throw error; }
          written += count;
        }
      };
      this.signal?.throwIfAborted();
      if (token.bytes.length === length) await write(token.bytes);
      else {
        const replay = this.state.replayString(token.span.start, token.span.end);
        const releaseOriginal = this.source.memoryBudget?.reserve(Math.min(this.source.chunkBytes, this.state.end));
        try { await this.run(replay.nextTokenWork(), write); }
        finally {
          this.releaseWindow?.();
          this.releaseWindow = undefined;
          this.state.clearWindow();
          releaseOriginal?.();
        }
      }
      this.signal?.throwIfAborted();
      if (written !== length) throw new PdfError("E_PARSE", "Incomplete stored PDF string");
      return { ...token, bytes: new Uint8Array(), storedBytes: { storage, position, byteLength: length } };
    } finally {
      this.active = false;
    }
  }
  async skipWhitespaceAndComments(): Promise<void> {
    if (this.active) throw new Error("PDF lexer operation is pending");
    this.active = true;
    try {
      await this.run(this.state.skipWhitespaceAndCommentsSteps());
    } finally {
      this.active = false;
    }
  }
}

export function tokenizeCos(bytes: Uint8Array, start = 0, end = bytes.length): CosToken[] {
  const lexer = new CosByteLexer(bytes, start, end);
  const tokens: CosToken[] = [];
  while (true) {
    const tok = lexer.nextToken();
    if (!tok) break;
    tokens.push(tok);
  }
  return tokens;
}
