export { encodePythonCodePoints } from "./python-json-encoding.js";
import { pythonJsonBytes } from './python-json-encoding.js';
import { utf8ByteLength, utf8Encoder, decodeLatin1, encodeLatin1 } from "./bytes.js";
import { readBytes, type ByteSource } from "safe-bash-contracts";
import { yieldTurn } from "safe-bash-contracts/yield";
import { Budget, hasCustomKeyOrder, invalidateCachedValueMetrics, JqError, JqLimitError, object, objectKeyIterator, objectSize, put, scalarJson, type Json } from "./limits.js";
import { Decimal, numericToken, isNumber, SMALL_DECIMALS } from "./numbers.js";

export class JqParseError extends JqError {
  constructor(readonly detail: string, readonly offset: number, readonly line = 1, readonly column = offset, readonly located = true) { super(detail); }
  diagnostic(): string { return this.located ? `${this.detail} at line ${this.line}, column ${this.column}` : this.detail; }
}
export function decodeUtf8(bytes: string, budget: Budget, fatal: boolean | "surrogatepass" | "javascript" = false, points?: number[]): string {
  budget.step(Math.ceil(bytes.length / 1024));
  if ((fatal === true || fatal === "javascript") && !points) return new TextDecoder("utf-8", { fatal: fatal === true, ignoreBOM: true }).decode(encodeLatin1(bytes));
  let ascii = true;
  for (let index = 0; index < bytes.length; index++) {
    if ((index & 1023) === 0) budget.signal.throwIfAborted();
    if (bytes.charCodeAt(index) >= 0x80) {
      ascii = false;
      break;
    }
  }
  if (ascii) { if (points) for (let i = 0; i < bytes.length; i++) points.push(bytes.charCodeAt(i)); return bytes; }
  const blocks: string[] = [];
  const block: number[] = [];
  let nextCheck = 0;
  for (let offset = 0; offset < bytes.length;) {
    if (offset >= nextCheck) { budget.signal.throwIfAborted(); nextCheck += 1024; }
    const first = bytes.charCodeAt(offset);
    let length = first < 0x80 ? 1 : first >= 0xc2 && first <= 0xdf ? 2 : first >= 0xe0 && first <= 0xef ? 3 : first >= 0xf0 && first <= 0xf4 ? 4 : 1;
    let point = first < 0x80 ? first : -1;
    if (length > bytes.length - offset) length = bytes.length - offset;
    else if (length > 1) {
      point = first & (0x7f >> length);
      for (let index = 1; index < length; index++) {
        const next = bytes.charCodeAt(offset + index);
        if (next < 0x80 || next > 0xbf) { point = -1; length = index; break; }
        point = (point << 6) | (next & 0x3f);
      }
      if (point < [0, 0, 0x80, 0x800, 0x10000][length]! || point > 0x10ffff || (fatal !== "surrogatepass" && point >= 0xd800 && point <= 0xdfff)) point = -1;
    }
    if (fatal && point < 0) throw new TypeError("Invalid UTF-8 JSON code point");
    points?.push(point < 0 ? 0xfffd : point);
    block.push(point < 0 ? 0xfffd : point);
    if (block.length === 1024) { blocks.push(String.fromCodePoint(...block)); block.length = 0; }
    offset += length;
  }
  if (block.length) blocks.push(String.fromCodePoint(...block));
  return blocks.join("");
}
const SHORT_JSON_STRINGS = new Array<string>(512);
function matchAsciiBytes(bytes: Uint8Array, start: number, expected: string): boolean {
  const len = expected.length;
  for (let i = 0; i < len; i++) {
    if (bytes[start + i] !== expected.charCodeAt(i)) return false;
  }
  return true;
}
function shortSliceString(bytes: Uint8Array, start: number, end: number): string {
  const len = end - start;
  if (len === 0) return "";
  if (len <= 16) {
    const first = bytes[start]!;
    const last = bytes[end - 1]!;
    const mid = bytes[(start + end) >> 1]!;
    const slot = ((first * 31 + mid * 131 + last * 17 + len * 13) & 511);
    const cached = SHORT_JSON_STRINGS[slot];
    if (cached !== undefined && cached.length === len && matchAsciiBytes(bytes, start, cached)) {
      return cached;
    }
    const s = decodeLatin1(bytes.subarray(start, start + len));
    SHORT_JSON_STRINGS[slot] = s;
    return s;
  }
  return decodeLatin1(bytes.subarray(start, start + len));
}

/** The Python JSON scanner accepts these constants but otherwise requires JSON
 * number syntax. Preserve the existing decimal representation after admission. */
function pythonJsonNumber(text: string, constants: boolean): boolean {
  try { return constants && ["NaN", "Infinity", "-Infinity"].includes(text) || typeof JSON.parse(text) === "number"; } catch { return false; }
}

class JsonParser {
  readonly #stack: (Json[] | Record<string, Json> | string)[] = [];
  #next: Json | undefined;
  #token = "";
  #tokenParts: string[] | undefined;
  #tokenPieces: string[] | undefined;
  #quoted = false;
  #chunkedString = false;
  #chunkedLeaf = false;
  #stringPoints: number[] | undefined;
  readonly #keyPoints = new Map<number, number[]>();
  #completedValues = 0;
  #escaped = false;
  #bom = 0;
  #bytes = 0;
  #depth = 0;
  #offset = 0;
  #line = 1;
  #column = 0;
  readonly events: Json[] = [];
  #_counts: WeakMap<object, number> | undefined;
  #_closed: WeakSet<object> | undefined;
  #_lastKey: WeakMap<object, string> | undefined;
  get #counts(): WeakMap<object, number> { return this.#_counts ??= new WeakMap(); }
  get #closed(): WeakSet<object> { return this.#_closed ??= new WeakSet(); }
  get #lastKey(): WeakMap<object, string> { return this.#_lastKey ??= new WeakMap(); }
  #reusableObj: Record<string, Json> = object();
  readonly #reusableKeys: string[] = [];
  readonly #reusableArr: Json[] = [];
  #reusableInUse = false;

  readonly #budget: Budget;
  readonly #stream: boolean;
  readonly #stringChunks: JsonInputOptions["stringChunks"] | undefined;
  readonly #profile: JsonInputOptions["profile"] | undefined;
  constructor(budget: Budget, stream = false, line = 1, column = 0, stringChunks?: JsonInputOptions["stringChunks"], profile?: JsonInputOptions["profile"]) {
    this.#budget = budget; this.#stream = stream; this.#stringChunks = stringChunks; this.#profile = profile;
    this.#line = line; this.#column = column;
    if (profile === "python39") this.#bom = 3; // The Python byte transcoder already handled the BOM.
  }
  releaseReusable(): void {
    invalidateCachedValueMetrics(this.#reusableObj);
    invalidateCachedValueMetrics(this.#reusableArr);
    this.#reusableInUse = false;
  }
  isQuotedUnescaped(): boolean {
    return this.#quoted && !this.#escaped && this.#bom >= 3;
  }
  isUnquotedReady(): boolean {
    return !this.#quoted && this.#bom >= 3;
  }
  isTopLevelIdle(): boolean {
    return !this.#quoted && !this.#escaped && this.#stack.length === 0 && this.#token === "" && this.#next === undefined;
  }
  tryParseFlatLine(bytes: Uint8Array, start: number, end: number): Json | undefined {
    const byteLen = end - start;
    if (byteLen < 2 || (byteLen > this.#budget.maxValueBytesSmi && byteLen > this.#budget.limits.maxValueBytes)) return undefined;
    if (bytes[start] !== 123 || bytes[end - 1] !== 125) return undefined;
    if (this.#budget.maxDepthSmi < 1) return undefined;
    const canReuse = !this.#reusableInUse;
    let obj = canReuse ? this.#reusableObj : object();
    const rKeys = this.#reusableKeys;
    let shapeMatch = canReuse && rKeys.length > 0;
    let usedArr = false;
    let pos = start + 1;
    let count = 0;
    if (pos < end - 1) {
      while (true) {
        if (bytes[pos] !== 34) return undefined;
        pos++;
        const keyStart = pos;
        let key: string;
        if (shapeMatch && count < rKeys.length) {
          const expectedKey = rKeys[count]!;
          const expectedEnd = keyStart + expectedKey.length;
          if (expectedEnd < end - 1 && bytes[expectedEnd] === 34 && matchAsciiBytes(bytes, keyStart, expectedKey)) {
            key = expectedKey;
            pos = expectedEnd;
          } else {
            while (pos < end - 1) {
              const c = bytes[pos]!;
              if (c === 34) break;
              if (c < 32 || c >= 127 || c === 92) return undefined;
              pos++;
            }
            if (pos >= end - 1) return undefined;
            key = shortSliceString(bytes, keyStart, pos);
            if (expectedKey !== key) {
              shapeMatch = false;
              const fresh = object();
              for (let k = 0; k < count; k++) {
                const prevKey = rKeys[k]!;
                fresh[prevKey] = obj[prevKey]!;
              }
              obj = fresh;
              if (canReuse) {
                this.#reusableObj = obj;
                rKeys.length = count;
              }
            }
          }
        } else {
          while (pos < end - 1) {
            const c = bytes[pos]!;
            if (c === 34) break;
            if (c < 32 || c >= 127 || c === 92) return undefined;
            pos++;
          }
          if (pos >= end - 1) return undefined;
          key = shortSliceString(bytes, keyStart, pos);
          if (shapeMatch) {
            shapeMatch = false;
            const fresh = object();
            for (let k = 0; k < count; k++) {
              const prevKey = rKeys[k]!;
              fresh[prevKey] = obj[prevKey]!;
            }
            obj = fresh;
            if (canReuse) {
              this.#reusableObj = obj;
              rKeys.length = count;
            }
          }
        }
        if (!shapeMatch) {
          if (Object.hasOwn(obj, key)) return undefined;
          if (canReuse) rKeys.push(key);
        }
        pos++;
        if (bytes[pos] !== 58) return undefined;
        pos++;
        if (pos >= end - 1) return undefined;
        const vFirst = bytes[pos]!;
        let val: Json;
        if (vFirst === 34) {
          pos++;
          const vStart = pos;
          while (pos < end - 1) {
            const c = bytes[pos]!;
            if (c === 34) break;
            if (c < 32 || c >= 127 || c === 92) return undefined;
            pos++;
          }
          if (pos >= end - 1) return undefined;
          val = shortSliceString(bytes, vStart, pos);
          pos++;
        } else if (vFirst === 116) {
          if (bytes[pos + 1] !== 114 || bytes[pos + 2] !== 117 || bytes[pos + 3] !== 101) return undefined;
          val = true;
          pos += 4;
        } else if (vFirst === 102) {
          if (bytes[pos + 1] !== 97 || bytes[pos + 2] !== 108 || bytes[pos + 3] !== 115 || bytes[pos + 4] !== 101) return undefined;
          val = false;
          pos += 5;
        } else if (vFirst === 110) {
          if (bytes[pos + 1] !== 117 || bytes[pos + 2] !== 108 || bytes[pos + 3] !== 108) return undefined;
          val = null;
          pos += 4;
        } else if (vFirst >= 48 && vFirst <= 57) {
          const nStart = pos;
          let num = vFirst - 48;
          pos++;
          if (vFirst === 48) {
            const nextC = bytes[pos]!;
            if (nextC !== 44 && nextC !== 125) return undefined;
            val = SMALL_DECIMALS[0]!;
          } else {
            while (pos < end - 1) {
              const c = bytes[pos]!;
              if (c < 48 || c > 57) break;
              num = num * 10 + (c - 48);
              pos++;
            }
            if (pos - nStart > 15) return undefined;
            const nextC = bytes[pos]!;
            if (nextC !== 44 && nextC !== 125) return undefined;
            if (num <= 1024) val = SMALL_DECIMALS[num]!;
            else {
              const s = String(num);
              val = new Decimal(s, 0, false, s, num);
            }
          }
        } else if (vFirst === 91) {
          pos++;
          let arr: Json[];
          if (canReuse && !usedArr) {
            usedArr = true;
            arr = this.#reusableArr;
          } else {
            arr = [];
          }
          let aIdx = 0;
          if (bytes[pos] === 93) {
            pos++;
          } else {
            while (pos < end - 1) {
              const eFirst = bytes[pos]!;
              let elem: Json;
              if (eFirst === 34) {
                pos++;
                const sStart = pos;
                while (pos < end - 1) {
                  const c = bytes[pos]!;
                  if (c === 34) break;
                  if (c < 32 || c >= 127 || c === 92) return undefined;
                  pos++;
                }
                if (pos >= end - 1) return undefined;
                elem = shortSliceString(bytes, sStart, pos);
                pos++;
              } else if (eFirst >= 48 && eFirst <= 57) {
                const nStart = pos;
                let num = eFirst - 48;
                pos++;
                if (eFirst !== 48) {
                  while (pos < end - 1) {
                    const c = bytes[pos]!;
                    if (c < 48 || c > 57) break;
                    num = num * 10 + (c - 48);
                    pos++;
                  }
                }
                if (pos - nStart > 15) return undefined;
                const nextC = bytes[pos]!;
                if (nextC !== 44 && nextC !== 93) return undefined;
                if (num <= 1024) elem = SMALL_DECIMALS[num]!;
                else {
                  const s = String(num);
                  elem = new Decimal(s, 0, false, s, num);
                }
              } else {
                return undefined;
              }
              arr[aIdx++] = elem;
              if (aIdx > this.#budget.maxCollectionSizeSmi && aIdx > this.#budget.limits.maxCollectionSize) return undefined;
              const aSep = bytes[pos]!;
              if (aSep === 44) {
                pos++;
                continue;
              }
              if (aSep === 93) {
                pos++;
                break;
              }
              return undefined;
            }
          }
          if (arr.length !== aIdx) arr.length = aIdx;
          val = arr;
        } else {
          return undefined;
        }
        count++;
        if (count > this.#budget.maxCollectionSizeSmi && count > this.#budget.limits.maxCollectionSize) return undefined;
        const kFirst = key.charCodeAt(0);
        if (kFirst >= 48 && kFirst <= 57 || key === "__proto__" || hasCustomKeyOrder(obj)) {
          if (shapeMatch) {
            shapeMatch = false;
            const fresh = object();
            for (let k = 0; k < count - 1; k++) {
              const prevKey = rKeys[k]!;
              put(fresh, prevKey, obj[prevKey]!);
            }
            obj = fresh;
            if (canReuse) {
              this.#reusableObj = obj;
              rKeys.length = count - 1;
              rKeys.push(key);
            }
          }
          put(obj, key, val);
        }
        else obj[key] = val;
        const sep = bytes[pos]!;
        if (sep === 44) {
          pos++;
          continue;
        }
        if (sep === 125 && pos === end - 1) break;
        return undefined;
      }
    }
    if (shapeMatch && count !== rKeys.length) {
      const fresh = object();
      for (let k = 0; k < count; k++) {
        const prevKey = rKeys[k]!;
        fresh[prevKey] = obj[prevKey]!;
      }
      obj = fresh;
      if (canReuse) {
        this.#reusableObj = obj;
        rKeys.length = count;
      }
    }
    if (canReuse) this.#reusableInUse = true;
    this.#bom = 3;
    this.#offset += byteLen + 1;
    this.#line++;
    this.#column = 0;
    this.#bytes = 0;
    this.#budget.step(count * 3 + 2);
    return obj;
  }
  appendQuotedSpan(span: string): void {
    const len = span.length;
    this.#offset += len;
    this.#column += len;
    this.#bytes += len;
    if (this.#bytes > this.#budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
    this.#appendQuoted(span);
  }
  appendTokenSpan(span: string): void {
    if (this.#profile && this.#completedValues) this.#fail("Extra data");
    const len = span.length;
    this.#offset += len;
    this.#column += len;
    this.#bytes += len;
    if (this.#bytes > this.#budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
    this.#token += span;
    this.#controlToken();
  }
  #appendQuoted(piece: string): void {
    // Chunked strings already flush bounded tokens and retain their own tails.
    if (this.#stringChunks) {
      this.#token += piece;
      this.#flushStringChunks();
    } else if (!this.#token && !this.#tokenPieces) this.#token = piece;
    else {
      const pieces = this.#tokenPieces ??= [this.#token];
      pieces.push(piece);
      if (pieces.length === 1024) {
        (this.#tokenParts ??= []).push(pieces.join(""));
        pieces.length = 0;
        this.#token = "";
      }
    }
  }
  #finishToken(): void {
    if (this.#tokenPieces) {
      this.#token = this.#tokenPieces.join("");
      this.#tokenPieces = undefined;
    }
    if (this.#tokenParts) {
      this.#tokenParts.push(this.#token);
      this.#token = this.#tokenParts.join("");
      this.#tokenParts = undefined;
    }
  }
  #controlToken(): void {
    if (this.#stringChunks && !this.#chunkedString && this.#token.length > this.#stringChunks.maxControlBytes) {
      throw new RangeError("JSON control token exceeds maxControlBytes");
    }
  }
  #flushStringChunks(final = false): void {
    if (!this.#chunkedString) { this.#controlToken(); return; }
    if (!final && this.#token.length < 4096) return;
    // Keep incomplete UTF-8 sequences and escaped surrogate pairs together.
    // The existing string decoder remains responsible for validation.
    let end = final ? this.#token.length : 0;
    if (!final) {
      for (let offset = 0; offset < this.#token.length;) {
        const code = this.#token.charCodeAt(offset);
        let count = 1;
        if (code === 92) {
          if (offset + 1 >= this.#token.length) break;
          count = this.#token[offset + 1] === "u" ? 6 : 2;
          if (offset + count > this.#token.length) break;
          if (count === 6) {
            const point = Number.parseInt(this.#token.slice(offset + 2, offset + 6), 16);
            if (point >= 0xd800 && point <= 0xdbff) count = 12;
          }
        } else if (code >= 0xc2 && code <= 0xdf) count = 2;
        else if (code >= 0xe0 && code <= 0xef) count = 3;
        else if (code >= 0xf0 && code <= 0xf4) count = 4;
        if (offset + count > this.#token.length) break;
        offset += count;
        end = offset;
      }
    }
    if (!end && !final) return;
    const tail = this.#token.slice(end);
    this.#token = this.#token.slice(0, end);
    const decoded = this.#string();
    this.#event([this.path(), decoded, final], this.#stringPoints);
    this.#token = tail;
  }
  path(error = false): Json[] {
    const path: Json[] = [];
    for (const frame of this.#stack) {
      if (Array.isArray(frame)) path.push(this.#counts.get(frame) ?? frame.length);
      else if (typeof frame === "string") path.push(frame);
    }
    const parent = this.#stack.at(-1);
    if (error && parent && typeof parent === "object" && !Array.isArray(parent)) path.push(null);
    return path;
  }
  #event(value: Json, points?: number[]): void {
    if (this.#stringChunks?.codePoints && Array.isArray(value)) {
      if (value.length === 1) value.push(null, "end");
      else if (value.length === 2) value.push(null);
      value.push({ key: this.#keyPoints.get(this.#stack.length - 1) ?? null, points: points ?? null });
    }
    this.#budget.value(value);
    this.events.push(value);
  }
  #leaf(value: Json): void {
    if (value !== null && typeof value === "object" && this.#closed.has(value)) return;
    this.#event([this.path(), value]);
  }
  #fail(detail: string, located = true): never {
    throw new JqParseError(detail, this.#offset, this.#line, this.#column, located);
  }
  #accept(value: Json): void {
    this.#budget.step();
    if (this.#next !== undefined) this.#fail("Expected separator between values");
    this.#next = value;
  }
  #literal(eof = false): void {
    this.#finishToken();
    if (!this.#token) return;
    const text = this.#token;
    const parent = this.#stack.at(-1);
    if (!this.#profile && text[0] === "'" && parent && typeof parent === "object" && !Array.isArray(parent)) {
      this.#fail("Invalid string literal; expected \", but got '");
    }
    const pattern = text[0] === "t" ? "true" : text[0] === "f" ? "false" : text.startsWith("nu") ? "null" : undefined;
    let value: Json | undefined;
    if (pattern) {
      if (text !== pattern) this.#fail("Invalid literal" + (eof ? " at EOF" : ""));
      value = pattern === "true" ? true : pattern === "false" ? false : null;
    } else {
      if (this.#profile && !pythonJsonNumber(text, this.#profile === "python39")) this.#fail("Invalid numeric literal" + (eof ? " at EOF" : ""));
      value = this.#profile === "javascript" ? Number(text) : numericToken(text, this.#budget);
      if (this.#profile && value instanceof Decimal) value = new Decimal(value.digits, value.exponent, value.negative, text, value.double);
      if (value === undefined) this.#fail("Invalid numeric literal" + (eof ? " at EOF" : ""));
    }
    this.#accept(value);
    this.#token = "";
  }
  #string(): string {
    this.#finishToken();
    const points = this.#stringChunks?.codePoints ? [] as number[] : undefined;
    this.#stringPoints = points;
    const decoding = this.#profile === "python39" ? (points ? "surrogatepass" : true) : this.#profile ?? false;
    let fastAscii = true;
    for (let index = 0; index < this.#token.length; index++) {
      const code = this.#token.charCodeAt(index);
      if (code === 92 || code < 0x20 || code >= 0x80) {
        fastAscii = false;
        break;
      }
    }
    if (fastAscii) {
      const steps = Math.ceil(this.#token.length / 1024);
      if (steps > 0) this.#budget.step(steps * 2);
      else this.#budget.signal.throwIfAborted();
      this.#budget.text(this.#token);
      if (points) for (let i = 0; i < this.#token.length; i++) points.push(this.#token.charCodeAt(i));
      return this.#token;
    }
    const parts: string[] = [];
    const pieces: string[] = [];
    let start = 0;
    for (let index = 0; index < this.#token.length; index++) {
      if (index % 1024 === 0) this.#budget.step();
      const character = this.#token[index]!;
      if (character === "\\") {
        pieces.push(decodeUtf8(this.#token.slice(start, index), this.#budget, decoding, points));
        const escaped = this.#token[++index];
        if (escaped === "u") {
          const digits = this.#token.slice(index + 1, index + 5);
          if (digits.length < 4) this.#fail("Invalid \\uXXXX escape");
          if (!/^[0-9a-f]{4}$/iu.test(digits)) this.#fail("Invalid characters in \\uXXXX escape");
          let point = parseInt(digits, 16);
          index += 4;
          if (point >= 0xd800 && point <= 0xdbff) {
            const tail = this.#token.slice(index + 1, index + 7);
            const low = /^\\u[0-9a-f]{4}$/iu.test(tail) ? parseInt(tail.slice(2), 16) : 0;
            if (low < 0xdc00 || low > 0xdfff) {
              if (!this.#profile) this.#fail("Invalid \\uXXXX\\uXXXX surrogate pair escape");
            } else {
              point = 0x10000 + ((point - 0xd800) << 10) + low - 0xdc00;
              index += 6;
            }
          }
          points?.push(point);
          pieces.push(String.fromCodePoint(!this.#profile && point >= 0xdc00 && point <= 0xdfff ? 0xfffd : point));
        } else {
          const escapes: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
          if (escaped === undefined || !Object.hasOwn(escapes, escaped)) this.#fail("Invalid escape");
          pieces.push(escapes[escaped]!);
          points?.push(escapes[escaped]!.charCodeAt(0));
        }
        if (pieces.length === 1024) {
          parts.push(pieces.join(""));
          pieces.length = 0;
        }
        start = index + 1;
      } else if (character.charCodeAt(0) < 0x20) this.#fail("Invalid string: control characters from U+0000 through U+001F must be escaped");
    }
    pieces.push(decodeUtf8(this.#token.slice(start), this.#budget, decoding, points));
    parts.push(pieces.join(""));
    const result = parts.join("");
    this.#budget.text(result);
    return result;
  }
  #done(): Json | undefined {
    if (this.#stack.length || this.#next === undefined) return undefined;
    if (this.#profile && this.#completedValues++) this.#fail("Extra data");
    const value = this.#next;
    this.#next = undefined;
    this.#budget.value(value);
    if (this.#stream && !this.#chunkedLeaf) this.#leaf(value);
    this.#chunkedLeaf = false;
    this.#bytes = 0;
    return value;
  }
  #append(): void {
    const parent = this.#stack.at(-1);
    if (this.#stream) {
      if (!this.#chunkedLeaf) this.#leaf(this.#next!);
      this.#chunkedLeaf = false;
      const container = typeof parent === "string" ? this.#stack.at(-2) as object : parent as object;
      const count = (this.#counts.get(container) ?? 0) + 1;
      this.#budget.collection(count);
      this.#counts.set(container, count);
      if (typeof parent === "string") { this.#keyPoints.delete(this.#stack.length - 1); this.#stack.pop(); }
      else if (!Array.isArray(parent)) this.#fail("Objects must consist of key:value pairs");
      this.#next = undefined;
      return;
    }
    if (Array.isArray(parent)) {
      if (this.#budget.limits.maxCollectionSize !== Infinity) this.#budget.collection(parent.length + 1);
      parent.push(this.#next!);
    } else if (typeof parent === "string") {
      const container = this.#stack.at(-2) as Record<string, Json>;
      if (this.#budget.limits.maxCollectionSize !== Infinity && !Object.hasOwn(container, parent)) {
        this.#budget.collection(objectSize(container) + 1);
      }
      put(container, parent, this.#next!);
      this.#stack.pop();
    } else this.#fail("Objects must consist of key:value pairs");
    this.#next = undefined;
  }
  #structure(character: string): void {
    const parent = this.#stack.at(-1);
    const closingPath = this.#stream && (character === "]" || character === "}") ? this.path() : undefined;
    const closingContainer = typeof parent === "string" ? this.#stack.at(-2) : parent;
    const closingCount = closingContainer && typeof closingContainer === "object" ? this.#counts.get(closingContainer) ?? 0 : 0;
    if (character === "[" || character === "{") {
      if (this.#next !== undefined) this.#fail("Expected separator between values");
      if (++this.#depth > this.#budget.limits.maxDepth) throw new JqLimitError("maxDepth");
      if (this.#stringChunks?.containers) this.#event([this.path(), character, "open"]);
      this.#stack.push(character === "[" ? [] : object());
    } else if (character === ":") {
      if (this.#next === undefined) this.#fail("Expected string key before ':'");
      if (!parent || Array.isArray(parent) || typeof parent === "string") this.#fail("':' not as part of an object");
      if (typeof this.#next !== "string") this.#fail("Object keys must be strings");
      if (this.#stream) this.#lastKey.set(parent as object, this.#next);
      if (this.#stringPoints) this.#keyPoints.set(this.#stack.length, this.#stringPoints);
      this.#stack.push(this.#next);
      this.#next = undefined;
    } else if (character === ",") {
      if (this.#next === undefined) this.#fail("Expected value before ','");
      if (!this.#stack.length) this.#fail("',' not as part of an object or array");
      this.#append();
    } else if (character === "]") {
      if (!Array.isArray(parent)) this.#fail("Unmatched ']'" + (this.#stream ? (this.#stack.length ? " in the middle of an object" : " at the top-level") : ""));
      if (this.#next !== undefined) this.#append();
      else if (parent.length || closingCount) this.#fail("Expected another array element");
      this.#next = this.#stack.pop() as Json;
      this.#depth--;
    } else if (character === "}") {
      if (!this.#stack.length) this.#fail("Unmatched '}'");
      if (this.#next !== undefined) {
        if (typeof parent !== "string") this.#fail("Objects must consist of key:value pairs");
        this.#append();
      } else {
        if (this.#stream && closingCount && typeof parent !== "string") this.#fail("Expected another key:value pair");
        if (typeof parent === "string" || Array.isArray(parent)) this.#fail("Unmatched '}'" + (this.#stream && Array.isArray(parent) ? " in the middle of an array" : ""));
        let hasKey = closingCount > 0;
        if (!hasKey) {
          for (const k in parent!) {
            if (Object.hasOwn(parent!, k)) { hasKey = true; break; }
          }
        }
        if (hasKey) this.#fail("Expected another key-value pair");
      }
      this.#next = this.#stack.pop() as Json;
      this.#depth--;
    }
    if (this.#stringChunks?.containers && (character === "]" || character === "}")) this.#event([this.path(), character, "close"]);
    if (closingPath && this.#next !== null && typeof this.#next === "object") {
      if (closingCount || (closingContainer && typeof closingContainer === "object" && (this.#counts.get(closingContainer) ?? 0))) {
        // A close event identifies the last child, including nested containers.
        if (Array.isArray(closingContainer)) closingPath[closingPath.length - 1] = (this.#counts.get(closingContainer) ?? 1) - 1;
        else if (typeof parent !== "string") closingPath.push(this.#lastKey.get(closingContainer as object)!);
        this.#event([closingPath]);
      } else {
        if (Array.isArray(closingContainer)) closingPath.pop();
        this.#event([closingPath, this.#next]);
      }
      this.#closed.add(this.#next);
    }
  }
  feed(character: string): Json | undefined {
    this.#offset++;
    if (this.#bom < 3) {
      if (character.charCodeAt(0) === [0xef, 0xbb, 0xbf][this.#bom]) { this.#bom++; return undefined; }
      if (this.#bom) this.#fail("Malformed BOM", false);
      this.#bom = 3;
    }
    if (character === "\n") { this.#line++; this.#column = 0; } else this.#column++;
    const space = character === " " || character === "\t" || character === "\r" || character === "\n";
    if (this.#profile && this.#completedValues && !space) this.#fail("Extra data");
    const structure = character === "[" || character === "]" || character === "{" || character === "}" || character === ":" || character === ",";
    const endsScalar = !this.#quoted && !this.#stack.length && this.#token !== "" && (space || structure || character === '"');
    if (!endsScalar && (this.#bytes || !space)) {
      if (++this.#bytes > this.#budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
    }
    if (this.#quoted) {
      if (character === '"' && !this.#escaped) {
        if (this.#chunkedString) {
          this.#flushStringChunks(true);
          this.#accept("");
          this.#chunkedLeaf = true;
          this.#chunkedString = false;
        } else this.#accept(this.#string());
        this.#token = "";
        this.#quoted = false;
        return this.#done();
      }
      this.#escaped = character === "\\" && !this.#escaped;
      this.#appendQuoted(character);
      return undefined;
    }
    if (!space && !structure && character !== '"') { this.#token += character; this.#controlToken(); return undefined; }
    this.#literal();
    const output = this.#done();
    if (character === '"') {
      this.#quoted = true;
      const parent = this.#stack.at(-1);
      this.#chunkedString = !!this.#stringChunks && (parent === undefined || Array.isArray(parent) || typeof parent === "string");
    }
    else if (structure) this.#structure(character);
    if (output !== undefined && (this.#quoted || this.#stack.length)) this.#bytes = 1;
    return this.#done() ?? output;
  }
  finish(boundary?: { line: number; column: number; eof: boolean }): Json | undefined {
    if (boundary && !boundary.eof && this.#stream && this.#quoted && !this.#stack.length) {
      // jq validates an interrupted top-level string as a literal in stream mode,
      // then discards it when resynchronizing at the record separator.
      this.#line = boundary.line;
      this.#column = boundary.column;
      this.#literal();
      return undefined;
    }
    if (boundary && !this.#stream && !this.#quoted && !this.#stack.length && this.#token && numericToken(this.#token, this.#budget) !== undefined) {
      throw new JqParseError(`Potentially truncated top-level numeric value${boundary.eof ? " at EOF" : ""}`, this.#offset, boundary.line, boundary.column);
    }
    if (boundary && !boundary.eof && this.#stack.length && !this.#stream && !this.#quoted && !this.#token && this.#next !== undefined) return undefined;
    if (boundary && !boundary.eof && (this.#quoted || this.#stack.length)) {
      throw new JqParseError("Truncated value", this.#offset, boundary.line, boundary.column);
    }
    if (this.#quoted) this.#fail("Unfinished string at EOF");
    this.#literal(true);
    if (this.#stack.length) this.#fail("Unfinished JSON term at EOF");
    const result = this.#done();
    if (this.#profile && !this.#completedValues) this.#fail("Expecting value");
    return result;
  }
}
export function parseJson(input: string, budget: Budget, byteEncoded = false): Json {
  const text = byteEncoded ? input : decodeLatin1(utf8Encoder.encode(input));
  if (text.length > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
  const parser = new JsonParser(budget);
  let value: Json | undefined;
  const accept = (next: Json | undefined): void => {
    if (next === undefined) return;
    if (value !== undefined) throw new JqParseError("Unexpected extra JSON values", 0, 1, 0, false);
    value = next;
  };
  for (let index = 0; index < text.length; index++) {
    if (index % 1024 === 0) budget.step();
    accept(parser.feed(text[index]!));
  }
  accept(parser.finish());
  if (value === undefined) throw new JqParseError("Expected JSON value", 0, 1, 0, false);
  return value;
}
export async function* readChunks(source: ByteSource, budget: Budget): AsyncGenerator<Uint8Array> {
  for await (const chunk of readBytes(source, budget.signal)) {
    { const _p = budget.tickSync(); if (_p) await _p; }
    if (chunk.byteLength === 0) { const pending = budget.ensureFreshWindow(); if (pending) await pending; }
    budget.inputBytes += chunk.byteLength;
    if (budget.inputBytes > budget.limits.maxInputBytes) throw new JqLimitError("maxInputBytes");
    let offset = 0;
    while (offset < chunk.length) {
      if (budget.inputLocation.complete) budget.inputLocation = { ...budget.inputLocation, complete: false };
      const newline = chunk.indexOf(10, offset);
      const end = Math.min(newline < 0 ? chunk.length : newline + 1, offset + 16384);
      budget.step(Math.ceil((end - offset) / 1024));
      const p1 = budget.tickSync();
      if (p1) await p1;
      if (newline >= 0 && end === newline + 1) { budget.inputLocation.line++; budget.inputLocation.complete = true; }
      yield chunk.subarray(offset, end);
      offset = end;
    }
  }
  budget.inputLocation.complete = true;
}
export interface JsonInputOptions {
  /** Requires stream. String values emit [path, text, final] chunks instead of
   * ordinary leaf events. Keys and numeric tokens are bounded controls. Chunks
   * preceding a parse error are provisional; consumers must discard them. */
  readonly stringChunks?: { readonly maxControlBytes: number; readonly containers?: boolean; /** Preserve Python code points in a fourth event field: { key, points }. Requires python39. */ readonly codePoints?: boolean };
  /** Python byte JSON or JavaScript TextDecoder/JSON.parse semantics, as one document. */
  readonly profile?: "python39" | "javascript";
  readonly stream?: boolean;
  readonly streamErrors?: boolean;
  readonly sequence?: boolean;
  readonly slurp?: boolean;
  readonly warning?: (message: string) => Promise<void>;
  readonly onValue?: (value: Json) => Promise<void> | void;
  readonly retainValues?: boolean;
  readonly onChunkEnd?: () => Promise<void> | void;
  readonly hasPendingDiagnostics?: () => boolean;
}
let sharedFlatParserInUse = false;

export interface FlatSchemaPlan {
  readonly numFields: number;
  readonly fieldHeaders: readonly Uint8Array[];
  readonly condFieldIdx: number;
  readonly projCount: number;
  readonly projSrcIdx: Int32Array;
  readonly projHeaders: readonly Uint8Array[];
}

const FIELD_VAL_START = new Int32Array(16);
const FIELD_VAL_END = new Int32Array(16);
const flatSchemaPlanCache = new Map<string, FlatSchemaPlan>();

function getOrCreateFlatSchemaPlan(
  rawChunk: Uint8Array,
  firstLineEnd: number,
  condKey: string | undefined,
  outKeys: readonly string[],
  srcKeys: readonly string[],
): FlatSchemaPlan | undefined {
  if (rawChunk[0] !== 123 || rawChunk[firstLineEnd - 1] !== 125) return undefined;
  const rKeys: string[] = [];
  let pos = 1;
  while (pos < firstLineEnd - 1) {
    if (rawChunk[pos] !== 34) return undefined;
    pos++;
    const kStart = pos;
    while (pos < firstLineEnd - 1) {
      const c = rawChunk[pos]!;
      if (c === 34) break;
      if (c < 32 || c >= 127 || c === 92) return undefined;
      pos++;
    }
    if (pos >= firstLineEnd - 1) return undefined;
    const key = decodeLatin1(rawChunk.subarray(kStart, pos));
    if (rKeys.includes(key)) return undefined;
    rKeys.push(key);
    if (rKeys.length > 16) return undefined;
    pos++;
    if (rawChunk[pos] !== 58) return undefined;
    pos++;
    const vFirst = rawChunk[pos]!;
    if (vFirst === 34) {
      pos++;
      while (pos < firstLineEnd - 1 && rawChunk[pos] !== 34) {
        const c = rawChunk[pos]!;
        if (c < 32 || c >= 127 || c === 92) return undefined;
        pos++;
      }
      if (pos >= firstLineEnd - 1) return undefined;
      pos++;
    } else {
      while (pos < firstLineEnd - 1 && rawChunk[pos] !== 44 && rawChunk[pos] !== 125) pos++;
    }
    const sep = rawChunk[pos]!;
    if (sep === 44) {
      pos++;
      continue;
    }
    if (sep === 125 && pos === firstLineEnd - 1) break;
    return undefined;
  }
  if (rKeys.length === 0) return undefined;
  const cacheKey = rKeys.join("\0") + "|" + (condKey ?? "") + "|" + outKeys.join(",") + "|" + srcKeys.join(",");
  let plan = flatSchemaPlanCache.get(cacheKey);
  if (plan) return plan;
  const fieldHeaders = rKeys.map((k, idx) => encodeLatin1((idx === 0 ? "{\"" : ",\"") + k + "\":"));
  const condFieldIdx = condKey === undefined ? -1 : (rKeys.indexOf(condKey) >= 0 ? rKeys.indexOf(condKey) : -2);
  const projCount = outKeys.length;
  const projSrcIdx = new Int32Array(projCount);
  const projHeaders: Uint8Array[] = new Array(projCount);
  for (let p = 0; p < projCount; p++) {
    projSrcIdx[p] = rKeys.indexOf(srcKeys[p]!);
    projHeaders[p] = encodeLatin1((p === 0 ? "{\"" : ",\"") + outKeys[p]! + "\":");
  }
  plan = { numFields: rKeys.length, fieldHeaders, condFieldIdx, projCount, projSrcIdx, projHeaders };
  if (flatSchemaPlanCache.size < 64) flatSchemaPlanCache.set(cacheKey, plan);
  return plan;
}

const LINE_STEP_OUT = new Int32Array(3);

function stepFlatSelectProjectLine(
  rawChunk: Uint8Array,
  pos: number,
  len: number,
  plan: FlatSchemaPlan,
  outBuf: Uint8Array,
  outPos: number,
): boolean {
  const lineStart = pos;
  const { numFields, fieldHeaders, condFieldIdx, projCount, projSrcIdx, projHeaders } = plan;
  for (let f = 0; f < numFields; f++) {
    const hdr = fieldHeaders[f]!;
    const hLen = hdr.length;
    if (pos + hLen >= len) return false;
    for (let hi = 0; hi < hLen; hi++) {
      if (rawChunk[pos + hi] !== hdr[hi]) return false;
    }
    pos += hLen;
    const vStart = pos;
    const vFirst = rawChunk[pos]!;
    if (vFirst === 34) {
      pos++;
      while (pos < len) {
        const c = rawChunk[pos]!;
        if (c === 34) break;
        if (c < 32 || c >= 127 || c === 92) return false;
        pos++;
      }
      if (pos >= len) return false;
      pos++;
    } else if (vFirst >= 48 && vFirst <= 57) {
      pos++;
      if (vFirst !== 48) {
        while (pos < len) {
          const c = rawChunk[pos]!;
          if (c < 48 || c > 57) break;
          pos++;
        }
        if (pos - vStart > 15) return false;
      }
    } else if (vFirst === 116) {
      if (rawChunk[pos + 1] !== 114 || rawChunk[pos + 2] !== 117 || rawChunk[pos + 3] !== 101) return false;
      pos += 4;
    } else if (vFirst === 102) {
      if (rawChunk[pos + 1] !== 97 || rawChunk[pos + 2] !== 108 || rawChunk[pos + 3] !== 115 || rawChunk[pos + 4] !== 101) return false;
      pos += 5;
    } else if (vFirst === 110) {
      if (rawChunk[pos + 1] !== 117 || rawChunk[pos + 2] !== 108 || rawChunk[pos + 3] !== 108) return false;
      pos += 4;
    } else {
      return false;
    }
    FIELD_VAL_START[f] = vStart;
    FIELD_VAL_END[f] = pos;
  }
  if (rawChunk[pos] !== 125 || rawChunk[pos + 1] !== 10) return false;
  if (pos - lineStart > 16384) return false;
  pos += 2;

  if (condFieldIdx >= 0) {
    const cByte = rawChunk[FIELD_VAL_START[condFieldIdx]!]!;
    if (cByte === 102 || cByte === 110) {
      LINE_STEP_OUT[0] = pos;
      LINE_STEP_OUT[1] = outPos;
      LINE_STEP_OUT[2] = 0;
      return true;
    }
  } else if (condFieldIdx === -2) {
    LINE_STEP_OUT[0] = pos;
    LINE_STEP_OUT[1] = outPos;
    LINE_STEP_OUT[2] = 0;
    return true;
  }

  const outCap = outBuf.length;
  for (let p = 0; p < projCount; p++) {
    const pHdr = projHeaders[p]!;
    const pLen = pHdr.length;
    if (outPos + pLen + 16 > outCap) return false;
    for (let hi = 0; hi < pLen; hi++) outBuf[outPos++] = pHdr[hi]!;
    const sIdx = projSrcIdx[p]!;
    if (sIdx >= 0) {
      const vs = FIELD_VAL_START[sIdx]!;
      const ve = FIELD_VAL_END[sIdx]!;
      if (outPos + (ve - vs) + 4 > outCap) return false;
      for (let vi = vs; vi < ve; vi++) outBuf[outPos++] = rawChunk[vi]!;
    } else {
      outBuf[outPos++] = 110;
      outBuf[outPos++] = 117;
      outBuf[outPos++] = 108;
      outBuf[outPos++] = 108;
    }
  }
  outBuf[outPos++] = 125;
  outBuf[outPos++] = 10;
  LINE_STEP_OUT[0] = pos;
  LINE_STEP_OUT[1] = outPos;
  LINE_STEP_OUT[2] = 1;
  return true;
}

export function tryProcessFlatSelectProjectChunkSync(
  rawChunk: Uint8Array,
  budget: Budget,
  condKey: string | undefined,
  outKeys: readonly string[],
  srcKeys: readonly string[],
  outBuf: Uint8Array,
  planHolder?: { cachedSchemaPlan?: FlatSchemaPlan | undefined },
  _sourceRef?: Uint8Array,
): number {
  if (sharedFlatParserInUse || budget.tickSync()) return -1;
  const len = rawChunk.byteLength;
  if (len === 0) return 0;
  if (rawChunk[0] !== 123 || rawChunk[len - 1] !== 10) return -1;
  const totalAfter = budget.inputBytes + len;
  if (totalAfter > budget.maxInputBytesSmi && totalAfter > budget.limits.maxInputBytes) return -1;
  // The AST may be shared by unrelated files. Resolve the schema from this input;
  // the schema cache still reuses plans with the same keys and projection.
  const firstNl = rawChunk.indexOf(10, 0);
  if (firstNl < 2 || firstNl > 16384) return -1;
  const plan = getOrCreateFlatSchemaPlan(rawChunk, firstNl, condKey, outKeys, srcKeys);
  if (planHolder) planHolder.cachedSchemaPlan = plan;
  if (!plan) return -1;

  let pos = 0;
  let outPos = 0;
  let lineCount = 0;
  let resultCount = 0;
  while (pos < len) {
    if (!stepFlatSelectProjectLine(rawChunk, pos, len, plan, outBuf, outPos)) return -1;
    pos = LINE_STEP_OUT[0]!;
    outPos = LINE_STEP_OUT[1]!;
    resultCount += LINE_STEP_OUT[2]!;
    lineCount++;
  }

  const steps = lineCount * (plan.numFields * 3 + 6) + resultCount * (plan.projCount * 2 + 2);
  budget.step(steps);
  if (budget.tickSync() || budget.needsYield()) return -1;
  if (resultCount > budget.maxResultsSmi && resultCount > budget.limits.maxResults) return -1;
  if (outPos > budget.maxOutputBytesSmi && outPos > budget.limits.maxOutputBytes) return -1;
  budget.inputBytes = totalAfter;
  budget.inputLocation.line = lineCount;
  budget.inputLocation.complete = true;
  budget.results = resultCount;
  budget.outputBytes = outPos;
  return outPos;
}

export function tryProcessFlatJsonChunkSync(
  rawChunk: Uint8Array,
  budget: Budget,
  onValue: (value: Json) => Promise<void> | void,
  onChunkEnd?: () => Promise<void> | void,
  hasPendingDiagnostics?: () => boolean,
): boolean {
  if (sharedFlatParserInUse || budget.tickSync()) return false;
  if (rawChunk.byteLength === 0) return true;
  if (rawChunk[0] !== 123 || rawChunk[rawChunk.byteLength - 1] !== 10) return false;
  const totalAfter = budget.inputBytes + rawChunk.byteLength;
  if (totalAfter > budget.maxInputBytesSmi && totalAfter > budget.limits.maxInputBytes) return false;
  // Pre-verify all lines are flat objects <= 16384 bytes before mutating state
  let checkOffset = 0;
  while (checkOffset < rawChunk.length) {
    const nl = rawChunk.indexOf(10, checkOffset);
    if (nl < 0 || nl + 1 > checkOffset + 16384 || rawChunk[checkOffset] !== 123 || rawChunk[nl - 1] !== 125) {
      return false;
    }
    checkOffset = nl + 1;
  }
  const parser = new JsonParser(budget, false);
  sharedFlatParserInUse = true;
  try {
    budget.inputBytes = totalAfter;
    let scanned = 0;
    let chunkOffset = 0;
    while (chunkOffset < rawChunk.length) {
      if (budget.inputLocation.complete) {
        if (hasPendingDiagnostics?.()) budget.inputLocation = { ...budget.inputLocation, complete: false };
        else budget.inputLocation.complete = false;
      }
      const newline = rawChunk.indexOf(10, chunkOffset);
      const segEnd = newline + 1;
      budget.step((segEnd - chunkOffset + 1023) >> 10);
      if (budget.tickSync()) return false;
      budget.inputLocation.line++;
      budget.inputLocation.complete = true;
      const fastObj = parser.tryParseFlatLine(rawChunk, chunkOffset, newline);
      if (fastObj === undefined) return false;
      scanned += segEnd - chunkOffset;
      if (scanned >= 1024) {
        scanned &= 1023;
        if (budget.tickSync()) return false;
      }
      const pending = onValue(fastObj);
      if (pending) return false;
      parser.releaseReusable();
      if (budget.needsYield()) return false;
      chunkOffset = segEnd;
    }
    const flushPending = onChunkEnd?.();
    if (flushPending) return false;
    return true;
  } finally {
    sharedFlatParserInUse = false;
  }
}

export async function* jsonValues(source: ByteSource, budget: Budget, options: JsonInputOptions = {}): AsyncGenerator<Json> {
  const python = options.profile === "python39";
  if (options.stringChunks && (!options.stream || !Number.isSafeInteger(options.stringChunks.maxControlBytes) || options.stringChunks.maxControlBytes < 1)) {
    throw new RangeError("stringChunks requires stream and a positive maxControlBytes");
  }
  if (options.stringChunks?.codePoints && !python) throw new RangeError("codePoints requires python39");
  let parser = new JsonParser(budget, options.stream, 1, 0, options.stringChunks, options.profile);
  let active = !options.sequence;
  let failed = false;
  let lineReturned = false;
  const values = function* (value: Json | undefined): Generator<Json> {
    if (options.stream ? parser.events.length > 0 : value !== undefined) lineReturned = column !== 0;
    if (options.stream) yield* parser.events.splice(0);
    else if (value !== undefined) yield value;
  };
  const failure = async function* (error: unknown, eof = false): AsyncGenerator<Json> {
    if (!(error instanceof JqParseError)) throw error;
    lineReturned = column !== 0;
    if (options.streamErrors) yield [error.diagnostic(), parser.path(true)];
    else if (options.sequence) {
      const message = `${error.diagnostic()}${eof ? "" : " (need RS to resync)"}`;
      if (budget.readingFilterInput) {
        if (!budget.inputLocation.complete) budget.inputLocation.line++;
        budget.inputLocation.complete = true;
        throw new JqError(message);
      }
      await options.warning?.(`ignoring parse error: ${message}`);
    }
    else {
      error.message = `parse error: ${error.diagnostic()}`;
      throw error;
    }
    failed = true;
  };
  let scanned = 0;
  let line = 1;
  let column = 0;
  let pendingTail: string | undefined;
  let sequenceTail = false;
  const input = python ? pythonJsonBytes(source, budget, options.stringChunks?.codePoints) : source;
  const iter = (typeof (input as { tryNextSync?: unknown }).tryNextSync === "function"
    ? (input as unknown as AsyncIterator<Uint8Array>)
    : readBytes(input, budget.signal)[Symbol.asyncIterator]()) as AsyncIterator<Uint8Array> & {
    tryNextSync?: () => IteratorResult<Uint8Array> | undefined;
  };
  let done = false;
  try {
    while (true) {
      const syncRes = typeof iter.tryNextSync === "function" ? iter.tryNextSync() : undefined;
      const res = syncRes ?? await iter.next();
      if (res.done) { done = true; break; }
      const rawChunk = res.value;
      if (rawChunk.byteLength === 0) { const pending = budget.ensureFreshWindow(); if (pending) await pending; }
      const pt = budget.tickSync();
      if (pt) await pt;
      if (!python) budget.inputBytes += rawChunk.byteLength;
      if (budget.inputBytes > budget.maxInputBytesSmi && budget.inputBytes > budget.limits.maxInputBytes) throw new JqLimitError("maxInputBytes");
      let fullText: string | undefined;
      let chunkOffset = 0;
      while (chunkOffset < rawChunk.length) {
        if (budget.inputLocation.complete) {
          if (options.hasPendingDiagnostics?.()) budget.inputLocation = { ...budget.inputLocation, complete: false };
          else budget.inputLocation.complete = false;
        }
        const newline = rawChunk.indexOf(10, chunkOffset);
        const segEnd = Math.min(newline < 0 ? rawChunk.length : newline + 1, chunkOffset + 16384);
        budget.step((segEnd - chunkOffset + 1023) >> 10);
        const pt = budget.tickSync();
        if (pt) await pt;
        if (newline >= 0 && segEnd === newline + 1) {
          budget.inputLocation.line++;
          budget.inputLocation.complete = true;
          if (pendingTail === undefined && active && !failed && !options.sequence && !options.stream && !options.streamErrors && !options.profile && parser.isTopLevelIdle()) {
            const fastObj = parser.tryParseFlatLine(rawChunk, chunkOffset, newline);
            if (fastObj !== undefined) {
              line++;
              column = 0;
              scanned += segEnd - chunkOffset;
              if (scanned >= 1024) {
                scanned &= 1023;
                const p = budget.tickSync();
                if (p) await p;
              }
              if (options.onValue) {
                const pending = options.onValue(fastObj);
                if (pending) await pending;
                else if (!options.retainValues) parser.releaseReusable();
                if (budget.needsYield()) {
                  const py = budget.tickSync(0);
                  if (py) await py;
                }
              } else {
                yield fastObj;
              }
              chunkOffset = segEnd;
              continue;
            }
          }
        }
        const textOffset = options.stringChunks ? chunkOffset : 0;
        const segmentText = options.stringChunks ? decodeLatin1(rawChunk.subarray(chunkOffset, segEnd)) : (fullText ??= decodeLatin1(rawChunk));
        for (let index = chunkOffset; index < segEnd; index++) {
          if ((++scanned & 1023) === 0) {
            const p = budget.tickSync();
            if (p) await p;
          }
          if (pendingTail === undefined && active && !failed) {
            if (parser.isQuotedUnescaped()) {
              let end = index;
              while (end < segEnd && (!options.stringChunks || end - index < 4096)) {
                const code = segmentText.charCodeAt(end - textOffset);
                if (code === 34 || code === 92 || code === 10 || code === 0 || code === 30) break;
                end++;
              }
              if (end > index) {
                try { parser.appendQuotedSpan(segmentText.slice(index - textOffset, end - textOffset)); }
                catch (error) { yield* failure(error); }
                if (options.stringChunks && parser.events.length) yield* parser.events.splice(0);
                column += end - index;
                scanned += end - index - 1;
                index = end - 1;
                continue;
              }
            } else if (parser.isUnquotedReady()) {
              const firstCode = segmentText.charCodeAt(index - textOffset);
              if (firstCode > 32 && firstCode !== 34 && firstCode !== 44 && firstCode !== 58 && firstCode !== 91 && firstCode !== 93 && firstCode !== 123 && firstCode !== 125 && firstCode !== 30) {
                let end = index + 1;
                while (end < segEnd) {
                  const c = segmentText.charCodeAt(end - textOffset);
                  if (c <= 32 || c === 34 || c === 44 || c === 58 || c === 91 || c === 93 || c === 123 || c === 125 || c === 30) break;
                  end++;
                }
                if (end > index + 1) {
                  parser.appendTokenSpan(segmentText.slice(index - textOffset, end - textOffset));
                  column += end - index;
                  scanned += end - index - 1;
                  index = end - 1;
                  continue;
                }
              }
            }
          }
          const character = segmentText[index - textOffset]!;
          // jq's line reader stops at an empty RS result in its final, unterminated
          // line. Hold that suffix until LF proves that reading should continue.
          if (options.sequence && !options.slurp && active && !failed && !lineReturned && character === "\x1e" && parser.isTopLevelIdle() && pendingTail === undefined) {
            pendingTail = "";
            sequenceTail = true;
          }
          if (!options.stringChunks && !options.profile && character === "\0" && pendingTail === undefined) pendingTail = "";
          if (pendingTail !== undefined) {
            pendingTail += character;
            if (!sequenceTail && pendingTail.length > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
            if (character === "\n") {
              const tail = pendingTail;
              pendingTail = undefined;
              sequenceTail = false;
              for (let ti = 0; ti < tail.length; ti++) {
                if ((++scanned & 1023) === 0) {
                  const p = budget.tickSync();
                  if (p) await p;
                }
                const tc = tail[ti]!;
                if (tc === "\n") { line++; column = 0; lineReturned = false; } else column++;
                if (options.sequence && tc === "\x1e") {
                  if (active && !failed) {
                    try { yield* values(parser.finish({ line, column, eof: false })); } catch (error) { yield* failure(error, true); }
                  }
                  parser = new JsonParser(budget, options.stream, line, column, options.stringChunks, options.profile);
                  active = true; failed = false;
                  continue;
                }
                if (!active) continue;
                if (!failed) {
                  try {
                    const produced = parser.feed(tc);
                    if (options.stream) {
                      if (parser.events.length) { lineReturned = column !== 0; yield* parser.events.splice(0); }
                    } else if (produced !== undefined) {
                      lineReturned = column !== 0;
                      yield produced;
                    }
                  } catch (error) { yield* failure(error); }
                }
                if (failed && options.streamErrors && !options.sequence && tc === "\n") {
                  parser = new JsonParser(budget, true, line, column, options.stringChunks, options.profile);
                  failed = false;
                }
              }
            }
            continue;
          }
          if (character === "\n") { line++; column = 0; lineReturned = false; } else column++;
          if (options.sequence && character === "\x1e") {
            if (active && !failed) {
              try { yield* values(parser.finish({ line, column, eof: false })); } catch (error) { yield* failure(error, true); }
            }
            parser = new JsonParser(budget, options.stream, line, column, options.stringChunks, options.profile);
            active = true; failed = false;
            continue;
          }
          if (!active) continue;
          if (!failed) {
            try {
              const produced = parser.feed(character);
              if (options.stream) {
                if (parser.events.length) { lineReturned = column !== 0; yield* parser.events.splice(0); }
              } else if (produced !== undefined) {
                lineReturned = column !== 0;
                yield produced;
              }
            } catch (error) { yield* failure(error); }
          }
          if (failed && options.streamErrors && !options.sequence && character === "\n") {
            parser = new JsonParser(budget, true, line, column, options.stringChunks, options.profile);
            failed = false;
          }
        }
        chunkOffset = segEnd;
      }
      if (options.onChunkEnd) {
        const pendingEnd = options.onChunkEnd();
        if (pendingEnd) await pendingEnd;
      }
    }
  } finally {
    if (!done) await iter.return?.();
  }
  budget.inputLocation.complete = true;
  if (!active) {
    yield* failure(new JqParseError("Unfinished abandoned text at EOF", 0, line, column), true);
  }
  if (active && !failed) {
    try { yield* values(parser.finish(options.sequence ? { line, column, eof: true } : undefined)); } catch (error) { yield* failure(error, true); }
  }
}

export async function* rawValues(sources: AsyncIterable<ByteSource>, budget: Budget, slurp: boolean): AsyncGenerator<string> {
  let buffer = "";
  let bytes = 2;
  const append = (text: string): void => {
    bytes += utf8ByteLength(JSON.stringify(text)) - 2;
    if (bytes > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
    buffer += text;
  };
  const appendDecoded = async (raw: string): Promise<void> => {
    for (let offset = 0; offset < raw.length;) {
      const limit = Math.min(raw.length, offset + 65536);
      let end = limit, lead = limit;
      // Keep a possible UTF-8 sequence together, including malformed sequences
      // that jq replaces as one unit rather than one replacement per byte.
      while (lead < raw.length && lead > limit - 3 && lead > offset &&
        raw.charCodeAt(lead) >= 0x80 && raw.charCodeAt(lead) <= 0xbf) lead--;
      const first = raw.charCodeAt(lead);
      const width = first >= 0xc2 && first <= 0xdf ? 2 : first >= 0xe0 && first <= 0xef ? 3 : first >= 0xf0 && first <= 0xf4 ? 4 : 1;
      if (width > 1 && lead + width > limit) end = lead;
      if (raw.length > 65536) await yieldTurn(budget.signal);
      append(decodeUtf8(raw.slice(offset, end), budget));
      offset = end;
    }
  };
  for await (const source of sources) {
    let pending = "";
    for await (const chunk of readChunks(source, budget)) {
      { const _p = budget.tickSync(); if (_p) await _p; }
      const newline = chunk[chunk.length - 1] === 10;
      pending += decodeLatin1(chunk);
      if (pending.length + bytes - (!slurp && newline ? 1 : 0) > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
      if (newline) {
        await appendDecoded(slurp ? pending : pending.slice(0, -1));
        pending = "";
        if (!slurp) { budget.value(buffer); yield buffer; buffer = ""; bytes = 2; }
      }
    }
    await appendDecoded(pending);
  }
  if (slurp || buffer) { budget.value(buffer); yield buffer; }
}

const DEFAULT_COLORS = ["0;90", "0;39", "0;39", "0;39", "0;32", "1;39", "1;39", "1;34"].map(code => `\x1b[${code}m`);

export interface JsonFormat {
  indent: string;
  /** Defaults to nonempty indentation for existing callers. */
  pretty?: boolean;
  ascii: boolean;
  color: boolean | readonly string[];
}

export type JsonFragment = { readonly bytes: number; readonly text: string } | {
  readonly bytes: number;
  readonly value: string;
  readonly start: number;
  readonly end: number;
  readonly quoted: boolean;
  readonly ascii?: boolean;
};

function* quotedFragments(value: string, budget: Budget, ascii = false): Generator<JsonFragment> {
  yield { text: '"', bytes: 1 };
  let offset = 0;
  while (offset < value.length) {
    const start = offset;
    const limit = Math.min(start + 32, value.length);
    budget.step(limit - start);
    let bytes = 0;
    while (offset < limit) {
      const code = value.charCodeAt(offset);
      if (code >= 0xd800 && code <= 0xdbff && offset + 1 === limit && limit < value.length) break;
      if (code >= 0xd800 && code <= 0xdbff && offset + 1 < limit) {
        const next = value.charCodeAt(offset + 1);
        if (next >= 0xdc00 && next <= 0xdfff) { bytes += ascii ? 12 : 4; offset += 2; continue; }
      }
      if (code === 34 || code === 92 || code === 8 || code === 9 || code === 10 || code === 12 || code === 13) bytes += 2;
      else if (code < 32 || code === 127 || (ascii && code > 127) || (code >= 0xd800 && code <= 0xdfff)) bytes += 6;
      else bytes += code < 128 ? 1 : code < 2048 ? 2 : 3;
      offset++;
    }
    yield { value, start, end: offset, bytes, quoted: true, ascii };
  }
  yield { text: '"', bytes: 1 };
}

export function renderJsonFragment(fragment: JsonFragment, budget: Budget): string {
  if ("text" in fragment) return fragment.text;
  budget.step(fragment.end - fragment.start);
  const text = fragment.value.slice(fragment.start, fragment.end);
  if (!fragment.quoted) return text;
  const quoted = JSON.stringify(text).slice(1, -1);
  if (!fragment.ascii && !text.includes("\x7f")) return quoted;
  let escaped = "";
  for (let index = 0; index < quoted.length; index++) {
    const code = quoted.charCodeAt(index);
    escaped += code === 127 || (fragment.ascii && code > 127) ? "\\u" + code.toString(16).padStart(4, "0") : quoted[index];
  }
  return escaped;
}

export function* jsonFragments(value: Json, budget: Budget, format: boolean | JsonFormat = false, depth = 0): Generator<JsonFragment> {
  budget.step();
  if (depth > budget.limits.maxDepth) throw new JqLimitError("maxDepth");
  const indent = typeof format === "boolean" ? format ? "  " : "" : format.indent;
  const pretty = typeof format === "boolean" ? format : format.pretty ?? indent !== "";
  const ascii = typeof format !== "boolean" && format.ascii;
  const palette = typeof format !== "boolean" && format.color;
  const colors = typeof palette === "boolean" ? DEFAULT_COLORS : palette;
  const kind = value === null ? 0 : value === false ? 1 : value === true ? 2 : typeof value === "string" ? 4 : isNumber(value) ? 3 : Array.isArray(value) ? 5 : 6;
  const color = palette && (colors[kind] ?? DEFAULT_COLORS[kind]!);
  if (color) yield { text: color, bytes: utf8ByteLength(color) };
  if (typeof value === "string") {
    yield* quotedFragments(value, budget, ascii);
    if (color) yield { text: "\x1b[0m", bytes: 4 };
    return;
  }
  if (value === null || typeof value !== "object" || isNumber(value)) {
    const text = scalarJson(value, budget);
    const nan = color && value !== null && text === "null";
    if (nan) {
      const text = colors[0] ?? DEFAULT_COLORS[0]!;
      yield { text, bytes: utf8ByteLength(text) };
    }
    for (let start = 0; start < text.length; start += 32) {
      const end = Math.min(start + 32, text.length);
      budget.step(end - start);
      yield { value: text, start, end, bytes: end - start, quoted: false };
    }
    if (nan) yield { text: "\x1b[0m", bytes: 4 };
    if (color) yield { text: "\x1b[0m", bytes: 4 };
    return;
  }
  if (depth + 1 > budget.limits.maxDepth) throw new JqLimitError("maxDepth");
  const array = Array.isArray(value);
  if (array) budget.collection(value.length);
  yield { text: array ? "[" : "{", bytes: 1 };
  let count = 0;
  const keys = array ? value.keys() : objectKeyIterator(value);
  for (const key of keys) {
    budget.step();
    budget.collection(count + 1);
    if (count++) yield { text: ",", bytes: 1 };
    if (pretty) {
      const bytes = 1 + indent.length * (depth + 1);
      budget.step(bytes);
      yield { text: `\n${indent.repeat(depth + 1)}`, bytes };
    }
    if (!array) {
      if (color) {
        const text = "\x1b[0m" + (colors[7] ?? DEFAULT_COLORS[7]!);
        yield { text, bytes: utf8ByteLength(text) };
      }
      yield* quotedFragments(String(key), budget, ascii);
      if (color) yield { text: "\x1b[0m" + color, bytes: 4 + utf8ByteLength(color) };
      yield { text: pretty ? ": " : ":", bytes: pretty ? 2 : 1 };
      if (color) yield { text: "\x1b[0m", bytes: 4 };
    }
    yield* jsonFragments((value as Record<string | number, Json>)[key]!, budget, format, depth + 1);
    if (color) yield { text: color, bytes: utf8ByteLength(color) };
  }
  if (pretty && count) {
    const bytes = 1 + indent.length * depth;
    budget.step(bytes);
    yield { text: `\n${indent.repeat(depth)}`, bytes };
  }
  if (color && count) yield { text: color, bytes: utf8ByteLength(color) };
  yield { text: array ? "]" : "}", bytes: 1 };
  if (color) yield { text: "\x1b[0m", bytes: 4 };
}

export async function measureValue(value: Json, budget: Budget, depth = 0, maxBytes = budget.limits.maxValueBytes): Promise<number> {
  { const _p = budget.tickSync(0); if (_p) await _p; }
  let bytes = 0;
  for (const fragment of jsonFragments(value, budget, false, depth)) {
    { const _p = budget.tickSync(0); if (_p) await _p; }
    bytes += fragment.bytes;
    if (bytes > maxBytes) throw new JqLimitError("maxValueBytes");
  }
  return bytes;
}

export function tryWriteCompactSync(
  value: Json,
  budget: Budget,
  buf: Uint8Array,
  startPos: number,
  suffix: string,
  maxBytes: number,
  knownKeys?: readonly string[],
): number {
  if (budget.needsYield()) return -1;
  if (value === null || typeof value !== "object" || Array.isArray(value) || isNumber(value) || budget.maxDepthSmi < 1) {
    return -1;
  }
  const obj = value as Record<string, Json>;
  if (!knownKeys && hasCustomKeyOrder(obj)) return -1;
  let pos = startPos;
  const cap = buf.length;
  if (pos + 2 + suffix.length > cap) return -1;
  buf[pos++] = 123; // '{'
  let count = 0;
  const maxValSmi = budget.maxValueBytesSmi;
  if (knownKeys) {
    for (let kIdx = 0; kIdx < knownKeys.length; kIdx++) {
      const key = knownKeys[kIdx]!;
      const kLen = key.length;
      if (kLen > maxValSmi && kLen > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
      if (pos + kLen + 5 + suffix.length > cap) return -1;
      if (count++ > 0) buf[pos++] = 44; // ','
      budget.collection(count);
      buf[pos++] = 34; // '"'
      for (let i = 0; i < kLen; i++) {
        const c = key.charCodeAt(i);
        if (c < 32 || c >= 127 || c === 34 || c === 92) return -1;
        buf[pos++] = c;
      }
      buf[pos++] = 34; // '"'
      buf[pos++] = 58; // ':'
      const v = obj[key]!;
      if (typeof v === "string") {
        const vLen = v.length;
        if (vLen > maxValSmi && vLen > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
        if (pos + vLen + 3 + suffix.length > cap) return -1;
        buf[pos++] = 34; // '"'
        for (let i = 0; i < vLen; i++) {
          const c = v.charCodeAt(i);
          if (c < 32 || c >= 127 || c === 34 || c === 92) return -1;
          buf[pos++] = c;
        }
        buf[pos++] = 34; // '"'
      } else {
        let vStr: string;
        if (typeof v === "number" && Number.isFinite(v)) {
          vStr = (v | 0) === v && v >= 0 && v <= 1024 && (v !== 0 || 1 / v > 0)
            ? SMALL_DECIMALS[v]!.text
            : Object.is(v, -0) ? "-0" : String(v);
        } else if (v instanceof Decimal && v.isFinite) {
          vStr = v.text;
        } else if (typeof v === "boolean") {
          vStr = v ? "true" : "false";
        } else if (v === null) {
          vStr = "null";
        } else {
          return -1;
        }
        const vLen = vStr.length;
        if (pos + vLen + 1 + suffix.length > cap) return -1;
        for (let i = 0; i < vLen; i++) buf[pos++] = vStr.charCodeAt(i);
      }
    }
  } else {
  for (const key in obj) {
    if (!Object.hasOwn(obj, key)) continue;
    const kLen = key.length;
    if (kLen > maxValSmi && kLen > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
    if (pos + kLen + 5 + suffix.length > cap) return -1;
    if (count++ > 0) buf[pos++] = 44; // ','
    budget.collection(count);
    buf[pos++] = 34; // '"'
    for (let i = 0; i < kLen; i++) {
      const c = key.charCodeAt(i);
      if (c < 32 || c >= 127 || c === 34 || c === 92) return -1;
      buf[pos++] = c;
    }
    buf[pos++] = 34; // '"'
    buf[pos++] = 58; // ':'
    const v = obj[key]!;
    if (typeof v === "string") {
      const vLen = v.length;
      if (vLen > maxValSmi && vLen > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
      if (pos + vLen + 3 + suffix.length > cap) return -1;
      buf[pos++] = 34; // '"'
      for (let i = 0; i < vLen; i++) {
        const c = v.charCodeAt(i);
        if (c < 32 || c >= 127 || c === 34 || c === 92) return -1;
        buf[pos++] = c;
      }
      buf[pos++] = 34; // '"'
    } else {
      let vStr: string;
      if (typeof v === "number" && Number.isFinite(v)) {
        vStr = (v | 0) === v && v >= 0 && v <= 1024 && (v !== 0 || 1 / v > 0)
          ? SMALL_DECIMALS[v]!.text
          : Object.is(v, -0) ? "-0" : String(v);
      } else if (v instanceof Decimal && v.isFinite) {
        vStr = v.text;
      } else if (typeof v === "boolean") {
        vStr = v ? "true" : "false";
      } else if (v === null) {
        vStr = "null";
      } else {
        return -1;
      }
      const vLen = vStr.length;
      if (pos + vLen + 1 + suffix.length > cap) return -1;
      for (let i = 0; i < vLen; i++) buf[pos++] = vStr.charCodeAt(i);
    }
  }
  }
  buf[pos++] = 125; // '}'
  const jsonLen = pos - startPos;
  if (jsonLen > maxValSmi && jsonLen > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
  if (jsonLen > maxBytes) throw new JqLimitError("maxOutputBytes");
  for (let i = 0; i < suffix.length; i++) buf[pos++] = suffix.charCodeAt(i);
  budget.step(jsonLen * 2 + count * 12 + 2);
  return pos;
}

export function tryStringifyCompactSync(
  value: Json,
  budget: Budget,
  maxBytes: number,
  limitName: "maxValueBytes" | "maxOutputBytes" = "maxOutputBytes",
): string | undefined {
  if (budget.needsYield()) return undefined;
  if (value === null || typeof value !== "object" || Array.isArray(value) || isNumber(value) || budget.limits.maxDepth < 1) {
    return undefined;
  }
  const obj = value as Record<string, Json>;
  if (hasCustomKeyOrder(obj)) return undefined;
  let out = "{";
  let count = 0;
  for (const key in obj) {
    if (!Object.hasOwn(obj, key)) continue;
    for (let i = 0; i < key.length; i++) {
      const c = key.charCodeAt(i);
      if (c < 32 || c >= 127 || c === 34 || c === 92) return undefined;
    }
    const v = obj[key]!;
    let vStr: string;
    if (typeof v === "number" && Number.isFinite(v)) {
      vStr = Object.is(v, -0) ? "-0" : String(v);
    } else if (v instanceof Decimal && v.isFinite) {
      vStr = v.text;
    } else if (typeof v === "boolean") {
      vStr = v ? "true" : "false";
    } else if (v === null) {
      vStr = "null";
    } else if (typeof v === "string") {
      for (let i = 0; i < v.length; i++) {
        const c = v.charCodeAt(i);
        if (c < 32 || c >= 127 || c === 34 || c === 92) return undefined;
      }
      vStr = `"${v}"`;
    } else {
      return undefined;
    }
    if (count++) out += ",";
    out += `"${key}":${vStr}`;
    budget.collection(count);
  }
  out += "}";
  if (out.length > maxBytes) throw new JqLimitError(limitName);
  budget.step(out.length * 2 + count * 12 + 2);
  return out;
}

export async function stringify(value: Json, budget: Budget, format: boolean | JsonFormat = false, maxBytes = budget.limits.maxValueBytes, limitName: "maxValueBytes" | "maxOutputBytes" = "maxValueBytes", asStringValue = false): Promise<string> {
  const p0 = budget.tickSync(0);
  if (p0) await p0;
  const isCompactPlain = !asStringValue && (format === false || (typeof format === "object" && !(format.pretty ?? format.indent !== "") && !format.ascii && !format.color));
  if (isCompactPlain && value !== null && typeof value === "object" && !Array.isArray(value) && !isNumber(value) && budget.limits.maxDepth >= 1) {
    let fastOk = true;
    let out = "{";
    let count = 0;
    for (const key of objectKeyIterator(value as Record<string, Json>)) {
      for (let i = 0; i < key.length; i++) {
        const c = key.charCodeAt(i);
        if (c < 32 || c >= 127 || c === 34 || c === 92) { fastOk = false; break; }
      }
      if (!fastOk) break;
      const v = (value as Record<string, Json>)[key]!;
      let vStr: string;
      if (typeof v === "number" && Number.isFinite(v)) {
        vStr = Object.is(v, -0) ? "-0" : String(v);
      } else if (v instanceof Decimal && v.isFinite) {
        vStr = v.text;
      } else if (typeof v === "boolean") {
        vStr = v ? "true" : "false";
      } else if (v === null) {
        vStr = "null";
      } else if (typeof v === "string") {
        for (let i = 0; i < v.length; i++) {
          const c = v.charCodeAt(i);
          if (c < 32 || c >= 127 || c === 34 || c === 92) { fastOk = false; break; }
        }
        if (!fastOk) break;
        vStr = `"${v}"`;
      } else {
        fastOk = false;
        break;
      }
      if (count++) out += ",";
      out += `"${key}":${vStr}`;
      budget.collection(count);
    }
    if (fastOk) {
      out += "}";
      if (out.length > maxBytes) throw new JqLimitError(limitName);
      const pEnd = budget.tickSync(out.length * 2 + count * 12 + 2);
      if (pEnd) await pEnd;
      return out;
    }
  }
  const parts: string[] = [];
  const fragments: string[] = [];
  let bytes = 0;
  let units = 0;
  let stringBytes = 2;
  for (const fragment of jsonFragments(value, budget, format)) {
    const pf = budget.tickSync(0);
    if (pf) await pf;
    bytes += fragment.bytes;
    if (bytes > maxBytes) throw new JqLimitError(limitName);
    const text = renderJsonFragment(fragment, budget);
    if (asStringValue) {
      for (const encoded of quotedFragments(text, budget)) stringBytes += encoded.bytes;
      stringBytes -= 2;
      if (stringBytes > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
    }
    budget.step();
    units += text.length;
    fragments.push(text);
    if (fragments.length === 1024) {
      parts.push(fragments.join(""));
      fragments.length = 0;
    }
  }
  if (fragments.length) parts.push(fragments.join(""));
  const pEnd = budget.tickSync(units);
  if (pEnd) await pEnd;
  return parts.join("");
}
