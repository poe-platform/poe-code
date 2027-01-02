import { shellValueByteLength } from "safe-bash-contracts/value";
import { decodeBase64, encodeBase64 } from "safe-bash-byte-codec-engine";
import { latin1Text } from "safe-bash-byte-engine";

export { latin1Text };

const encoder = new TextEncoder();

const hexPairs = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, "0"));

export function bytesToHex(bytes: Uint8Array): string {
  let result = "";
  for (let i = 0; i < bytes.length; i++) result += hexPairs[bytes[i]!]!;
  return result;
}

export function latin1Bytes(text: string): Uint8Array {

  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index) & 255;
  return bytes;
}

export function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;

  for (let index = 0; index < left.byteLength; index++) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

export function compareUtf8(left: string, right: string): number {
  if (left === right) return 0;
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    if (a[index] !== b[index]) return a[index]! - b[index]!;
  }
  return a.length - b.length;
}

const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

export function isByteEncoding(value: string): boolean {
  return ["utf8", "utf-8", "latin1", "binary", "ascii", "utf16le", "utf-16le", "ucs2", "ucs-2", "hex", "base64", "base64url"].includes(value.toLowerCase());
}

function hexDigit(code: number): number {
  code &= 255;
  if (code >= 48 && code <= 57) return code - 48;
  code |= 32;
  return code >= 97 && code <= 102 ? code - 87 : -1;
}

function hexByte(value: string, offset: number): number {
  return (hexDigit(value.charCodeAt(offset)) << 4) | hexDigit(value.charCodeAt(offset + 1));
}

export function encodeBytes(value: string | ArrayLike<number> | ArrayBufferLike, encodingOrOffset?: string | number, length?: number): Uint8Array {
  if (typeof value !== "string") {
    if (value instanceof ArrayBuffer || typeof SharedArrayBuffer !== "undefined" && value instanceof SharedArrayBuffer) {
      return new Uint8Array(value, typeof encodingOrOffset === "number" ? encodingOrOffset : 0, length);
    }
    return Uint8Array.from(value as ArrayLike<number>);
  }
  const encoding = typeof encodingOrOffset === "string" ? encodingOrOffset.toLowerCase() : "utf8";
  if (encoding === "latin1" || encoding === "binary" || encoding === "ascii") return latin1Bytes(value);
  if (["utf16le", "utf-16le", "ucs2", "ucs-2"].includes(encoding)) {
    const bytes = new Uint8Array(value.length * 2);
    for (let i = 0; i < value.length; i++) { const code = value.charCodeAt(i); bytes[i * 2] = code & 255; bytes[i * 2 + 1] = code >>> 8; }
    return bytes;
  }
  if (encoding === "hex") {
    const bytes: number[] = [];
    for (let i = 0; i + 1 < value.length; i += 2) {
      const byte = hexByte(value, i);
      if (byte < 0) break;
      bytes.push(byte);
    }
    return Uint8Array.from(bytes);
  }
  if (encoding === "base64" || encoding === "base64url") {
    // Preserve raw-byte decoding: mask UTF-16 code units before interpreting padding.
    const bytes = latin1Bytes(value), padding = bytes.indexOf(61);
    return decodeBase64(padding < 0 ? bytes : bytes.subarray(0, padding));
  }
  if (encoding !== "utf8" && encoding !== "utf-8") throw new TypeError(`Unknown byte encoding: ${encoding}`);
  return encoder.encode(value);
}

export function decodeBytes(bytes: Uint8Array, encoding = "utf8", start = 0, end = bytes.length): string {
  bytes = bytes.subarray(Math.max(0, start), Math.max(0, end));
  encoding = encoding.toLowerCase();
  if (encoding === "latin1" || encoding === "binary") return latin1Text(bytes);
  if (encoding === "ascii") { let result = ""; for (const byte of bytes) result += String.fromCharCode(byte & 127); return result; }
  if (encoding === "hex") return bytesToHex(bytes);
  if (["utf16le", "utf-16le", "ucs2", "ucs-2"].includes(encoding)) {
    let result = ""; for (let i = 0; i + 1 < bytes.length; i += 2) result += String.fromCharCode(bytes[i]! | bytes[i + 1]! << 8); return result;
  }
  if (encoding === "base64" || encoding === "base64url") {
    const result = encodeBase64(bytes);
    return encoding === "base64url" ? result.replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "") : result;
  }
  if (encoding !== "utf8" && encoding !== "utf-8") throw new TypeError(`Unknown byte encoding: ${encoding}`);
  return decoder.decode(bytes);
}

export function byteLength(value: string | ArrayBufferLike | ArrayBufferView, encoding = "utf8"): number {
  if (typeof value !== "string") return value.byteLength;
  encoding = encoding.toLowerCase();
  if (["latin1", "binary", "ascii"].includes(encoding)) return value.length;
  if (["utf16le", "utf-16le", "ucs2", "ucs-2"].includes(encoding)) return value.length * 2;
  if (encoding === "hex") return value.length >>> 1;
  if (encoding === "base64" || encoding === "base64url") {
    let length = value.length; if (value[length - 1] === "=") length--; if (value[length - 1] === "=") length--; return Math.floor(length * 3 / 4);
  }
  return shellValueByteLength(value);
}

export function concatBytes(chunks: readonly Uint8Array[], length = chunks.reduce((size, chunk) => size + chunk.length, 0)): Uint8Array {
  const result = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    const count = Math.min(chunk.length, length - offset);
    if (count <= 0) continue;
    result.set(count === chunk.length ? chunk : chunk.subarray(0, count), offset);
    offset += count;
  }
  return result;
}

export function compareByteArrays(left: Uint8Array, right: Uint8Array): number {
  for (let i = 0; i < Math.min(left.length, right.length); i++) if (left[i] !== right[i]) return left[i]! - right[i]!;
  return left.length - right.length;
}

export function indexOfBytes(bytes: Uint8Array, needle: Uint8Array | number, start = 0): number {
  if (typeof needle === "number") return bytes.indexOf(needle, start);
  const from = Math.max(0, start);
  const last = bytes.length - needle.length;
  if (!needle.length) return from <= last ? from : -1;
  if (!Number.isInteger(from)) return -1;
  for (let i = from; i <= last; i++) {
    if (bytes[i] !== needle[0]) {
      i = bytes.indexOf(needle[0]!, i + 1);
      if (i < 0 || i > last) return -1;
    }
    let j = 1;
    while (j < needle.length && bytes[i + j] === needle[j]) j++;
    if (j === needle.length) return i;
  }
  return -1;
}

export function writeEncodedBytes(bytes: Uint8Array, text: string, offset = 0, lengthOrEncoding: number | string = bytes.length - offset, encoding = "utf8"): number {
  const length = typeof lengthOrEncoding === "number" ? lengthOrEncoding : bytes.length - offset;
  if (typeof lengthOrEncoding === "string") encoding = lengthOrEncoding;
  encoding = encoding.toLowerCase();
  if ((encoding === "latin1" || encoding === "binary" || encoding === "ascii")
    && Number.isInteger(offset) && offset >= 0 && offset <= bytes.length
    && Number.isInteger(length) && length >= 0) {
    const count = Math.min(text.length, length, bytes.length - offset);
    for (let i = 0; i < count; i++) bytes[offset + i] = text.charCodeAt(i) & 255;
    return count;
  }
  const target = bytes.subarray(offset, offset + length);
  if (encoding === "hex") {
    const limit = Math.min(target.length, text.length >>> 1);
    let count = 0;
    while (count < limit) {
      const byte = hexByte(text, count * 2);
      if (byte < 0) break;
      target[count++] = byte;
    }
    return count;
  }
  if (encoding === "utf8" || encoding === "utf-8") return encoder.encodeInto(text, target).written;
  if (["utf16le", "utf-16le", "ucs2", "ucs-2"].includes(encoding)) {
    const count = Math.min(text.length, Math.floor(target.length / 2));
    for (let i = 0; i < count; i++) {
      const code = text.charCodeAt(i);
      target[i * 2] = code & 255;
      target[i * 2 + 1] = code >>> 8;
    }
    return count * 2;
  }
  const source = encodeBytes(text, encoding), count = Math.min(target.length, source.length);
  target.set(source.subarray(0, count)); return count;
}
