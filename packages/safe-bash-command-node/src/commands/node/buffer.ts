import { byteLength, decodeBytes, encodeBytes, isByteEncoding } from "safe-bash-io-engine/byte-encoding";
import { bufferNumbersSource } from "../../buffer-numbers.js";
import { commandLimits } from "../safejs/options.js";
import type { SafeJsModule } from "../safejs/types.js";
import type { NodeSafeJsCommandOptions } from "./types.js";

// The byte storage and methods belong to the guest. Only bounded encoding
// conversions and comparison chunks cross the host bridge; no native Buffer escapes.
export const bufferSource = `
const bufferBytes = Uint8Array;
const bufferViewPrototype = Object.getPrototypeOf(Uint8Array.prototype);
const bufferLength = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(bufferViewPrototype, "byteLength").get);
const bufferStorage = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(bufferViewPrototype, "buffer").get);
const bufferByteOffset = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(bufferViewPrototype, "byteOffset").get);
class Buffer extends Uint8Array {
  constructor(value, encodingOrOffset, length) {
    if (typeof value === "string") super(__safeBashBuffer.encode(value, encodingOrOffset));
    else super(value, encodingOrOffset, length);
  }
  static from(value, encodingOrOffset, length) {
    if (typeof value === "string") return new Buffer(__safeBashBuffer.encode(value, encodingOrOffset));
    if (value instanceof ArrayBuffer) return new Buffer(value, encodingOrOffset, length);
    if (value && typeof value === "object") {
      const converted = value.valueOf && value.valueOf();
      if (converted != null && converted !== value && (typeof converted === "string" || typeof converted === "object")) {
        return Buffer.from(converted, encodingOrOffset, length);
      }
      if (ArrayBuffer.isView(value) || value.length !== undefined) {
        const size = value.length;
        if (typeof size !== "number" || !(size > 0)) return new Buffer(0);
        const bytes = new Buffer(size);
        bytes.set(value);
        return bytes;
      }
      if (value.type === "Buffer" && Array.isArray(value.data)) return new Buffer(value.data);
      if (typeof value[Symbol.toPrimitive] === "function") {
        const primitive = value[Symbol.toPrimitive]("string");
        if (typeof primitive === "string") return new Buffer(__safeBashBuffer.encode(primitive, encodingOrOffset));
      }
    }
    throw new TypeError("Buffer.from requires a string, byte array or ArrayBuffer");
  }
  static isBuffer(value) { return value instanceof Buffer; }
  static isEncoding = __safeBashBuffer.isEncoding;
  static byteLength(value, encoding) {
    if (typeof value === "string") return __safeBashBuffer.byteLength(value, encoding);
    if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return value.byteLength;
    throw new TypeError("Buffer.byteLength requires a string, ArrayBuffer or view");
  }
  static concat(list, totalLength) {
    if (!Array.isArray(list) || !list.every(value => value instanceof Uint8Array)) throw new TypeError("Buffer.concat requires byte arrays");
    if (list.length === 0) return Buffer.alloc(0);
    if (totalLength === undefined) totalLength = list.reduce((size, value) => size + value.length, 0);
    if (typeof totalLength !== "number") throw new TypeError("Buffer length must be a number");
    if (!Number.isInteger(totalLength) || totalLength < 0) throw new RangeError("Invalid Buffer length");
    const result = Buffer.alloc(totalLength);
    let offset = 0;
    for (const value of list) {
      const count = Math.min(value.length, result.length - offset);
      result.set(value.subarray(0, count), offset);
      offset += count;
    }
    return result;
  }
  toString(encoding, start = 0, end = this.length) {
    start = Math.min(this.length, Math.max(0, Math.trunc(start) || 0));
    end = Math.min(this.length, Math.max(0, Math.trunc(end) || 0));
    const view = super.subarray(start, Math.max(start, end));
    return __safeBashBuffer.decodeView ? __safeBashBuffer.decodeView(view, encoding) : __safeBashBuffer.decode(Array.from(view), encoding);
  }
  subarray(start, end) {
    const view = super.subarray(start, end);
    return new Buffer(view.buffer, view.byteOffset, view.byteLength);
  }
  fill(value, offset, end, encoding) {
    const length = bufferLength(this);
    if (typeof value === "string") {
      if (offset === undefined || typeof offset === "string") {
        encoding = offset; offset = 0; end = length;
      } else if (typeof end === "string") { encoding = end; end = length; }
      if (encoding == null) encoding = undefined;
      if (encoding !== undefined && encoding !== "") {
        if (typeof encoding !== "string") throw Object.assign(new TypeError("encoding must be a string"), { code: "ERR_INVALID_ARG_TYPE" });
        if (!Buffer.isEncoding(encoding)) throw Object.assign(new TypeError("Unknown encoding: " + encoding), { code: "ERR_UNKNOWN_ENCODING" });
      }
      if (value === "") value = 0;
    }
    if (offset === undefined) { offset = 0; end = length; }
    else {
      for (const [name, index, maximum] of [["offset", offset, Number.MAX_SAFE_INTEGER], ["end", end === undefined ? length : end, length]]) {
        if (typeof index !== "number") throw Object.assign(new TypeError(name + " must be a number"), { code: "ERR_INVALID_ARG_TYPE" });
        if (!Number.isInteger(index) || index < 0 || index > maximum) throw Object.assign(new RangeError("Invalid Buffer fill " + name), { code: "ERR_OUT_OF_RANGE" });
      }
      if (end === undefined) end = length;
      if (offset >= end) return this;
    }
    if (typeof value === "string") value = Buffer.from(value, encoding);
    if (!ArrayBuffer.isView(value)) return super.fill(value, offset, end);
    if (offset === end) return this;
    const pattern = new bufferBytes(value.buffer, value.byteOffset, value.byteLength);
    if (pattern.length === 0) throw Object.assign(new TypeError("Invalid Buffer fill pattern"), { code: "ERR_INVALID_ARG_VALUE" });
    const count = Math.min(pattern.length, end - offset);
    // Seed with memmove semantics for aliased patterns, then repeat guest-owned
    // bytes without per-byte callbacks or allocating another pattern copy.
    super.set(new bufferBytes(pattern.buffer, pattern.byteOffset, count), offset);
    for (let filled = count; filled < end - offset; filled *= 2) {
      super.copyWithin(offset + filled, offset, offset + Math.min(filled, end - offset - filled));
    }
    return this;
  }
  copy(target, targetStart = 0, sourceStart = 0, sourceEnd = this.length) {
    if (!(target instanceof Uint8Array)) throw Object.assign(new TypeError("Buffer.copy target must be a byte array"), { code: "ERR_INVALID_ARG_TYPE" });
    const index = value => { const number = +value; return Number.isFinite(number) ? Math.floor(number) : 0; };
    targetStart = index(targetStart); sourceStart = index(sourceStart); sourceEnd = index(sourceEnd);
    if (targetStart < 0 || sourceStart < 0 || sourceStart > this.length || sourceEnd < 0) throw Object.assign(new RangeError("Invalid Buffer copy range"), { code: "ERR_OUT_OF_RANGE" });
    const count = Math.max(0, Math.min(sourceEnd, this.length) - sourceStart);
    const length = Math.min(count, Math.max(0, target.length - targetStart));
    if (length > 0) target.set(super.subarray(sourceStart, sourceStart + length), targetStart);
    return length;
  }
  equals(other) {
    if (!(other instanceof bufferBytes) || !ArrayBuffer.isView(other)) throw new TypeError("Buffer.equals requires a byte array");
    if (this === other) return true;
    const length = bufferLength(this);
    if (length !== bufferLength(other)) return false;
    if (length === 0) return true;
    if (this[0] !== other[0]) return false;
    if (length <= 64 || !__safeBashBuffer.equals) {
      for (let index = 1; index < length; index++) if (this[index] !== other[index]) return false;
      return true;
    }
    const left = bufferStorage(this), right = bufferStorage(other);
    const leftOffset = bufferByteOffset(this), rightOffset = bufferByteOffset(other);
    // Bound scratch memory and return to the host budget check every 64 KiB.
    // Typed-array construction copies bytes without invoking iteration/species hooks.
    for (let offset = 0; offset < length; offset += 65536) {
      const count = length - offset < 65536 ? length - offset : 65536;
      const a = new bufferBytes(new bufferBytes(left, leftOffset + offset, count));
      const b = new bufferBytes(new bufferBytes(right, rightOffset + offset, count));
      if (!__safeBashBuffer.equals(bufferStorage(a), bufferStorage(b))) return false;
    }
    return true;
  }
  indexOf(value, byteOffset, encoding) { return bufferSearch(this, value, byteOffset, encoding, false); }
  lastIndexOf(value, byteOffset, encoding) { return bufferSearch(this, value, byteOffset, encoding, true); }
  includes(value, byteOffset, encoding) { return this.indexOf(value, byteOffset, encoding) !== -1; }
  toJSON() { return { type: "Buffer", data: Array.from(this) }; }
}
function bufferSearch(buffer, value, byteOffset, encoding, reverse) {
  if (!(buffer instanceof Uint8Array)) throw new TypeError("Buffer search requires a byte-array receiver");
  if (typeof byteOffset === "string") { encoding = byteOffset; byteOffset = undefined; }
  else if (byteOffset > 0x7fffffff) byteOffset = 0x7fffffff;
  else if (byteOffset < -0x80000000) byteOffset = -0x80000000;
  byteOffset = +byteOffset;
  if (Number.isNaN(byteOffset)) byteOffset = reverse ? buffer.length : 0;
  byteOffset = Math.trunc(byteOffset);
  if (typeof value === "number") {
    return Uint8Array.prototype[reverse ? "lastIndexOf" : "indexOf"].call(buffer, value & 255, byteOffset);
  }
  const stringValue = typeof value === "string";
  const width = typeof encoding === "string" && ["utf16le","utf-16le","ucs2","ucs-2"].includes(encoding.toLowerCase()) ? 2 : 1;
  if (stringValue) {
    if (encoding !== undefined && !Buffer.isEncoding(encoding)) throw new TypeError("Unknown Buffer encoding");
    value = Buffer.from(value, encoding);
  } else if (!(value instanceof Uint8Array)) throw new TypeError("Buffer search requires a string, number or byte array");
  const byteLength = stringValue && width === 2 ? buffer.length - buffer.length % 2 : buffer.length;
  if (byteOffset < 0) byteOffset += byteLength;
  if (!value.length) return Math.max(0, Math.min(byteOffset, byteLength));
  if (reverse && byteOffset < 0) return -1;
  byteOffset = Math.max(0, byteOffset);
  if (value.length > byteLength || !reverse && byteOffset + value.length > byteLength) return -1;
  const length = Math.floor(buffer.length / width), count = Math.floor(value.length / width);
  if (!count || count > length) return -1;
  let start = Math.floor(byteOffset / width);
  if (reverse) start = Math.min(start, length - count);
  for (let index = start; reverse ? index >= 0 : index <= length - count; index += reverse ? -1 : 1) {
    let matched = true;
    for (let byte = 0; byte < count * width; byte++) {
      if (buffer[index * width + byte] !== value[byte]) { matched = false; break; }
    }
    if (matched) return index * width;
  }
  // Node's byte-needle UCS-2 search reports its truncated end sentinel for
  // an odd-sized haystack; string needles use the complete code-unit length.
  return !stringValue && width === 2 && buffer.length % 2 ? length * 2 : -1;
}
Buffer.prototype.slice = Buffer.prototype.subarray;
for (const width of [2, 4, 8]) {
  Buffer.prototype["swap" + width * 8] = function() {
    const length = bufferLength(this);
    if (length % width !== 0) throw Object.assign(new RangeError("Buffer size must be a multiple of " + width * 8 + "-bits"), { code: "ERR_INVALID_BUFFER_SIZE" });
    for (let offset = 0; offset < length; offset += width) {
      for (let byte = 0; byte < width / 2; byte++) {
        const left = offset + byte, right = offset + width - 1 - byte;
        const value = this[left];
        this[left] = this[right];
        this[right] = value;
      }
    }
    return this;
  };
}
Buffer.alloc = function alloc(size, fill = 0, encoding) {
  if (typeof size !== "number") throw new TypeError("Buffer size must be a number");
  if (!Number.isFinite(size) || size < 0) throw new RangeError("Invalid Buffer size");
  const result = new Buffer(size);
  if (result.length > 0) result.fill(fill, 0, result.length, typeof encoding === "string" ? encoding : undefined);
  return result;
};
Buffer.allocUnsafe = Buffer.alloc;
Buffer.allocUnsafeSlow = Buffer.alloc;
${bufferNumbersSource}
`;

export function bufferBindings<Budget>(options: NodeSafeJsCommandOptions<Budget>): SafeJsModule {
  const limits = commandLimits(options.limits);
  const declare = options.runtime.declareHostOperation;
  const exceeded = (resource: "arrayLength" | "stringLength"): never => {
    throw Object.assign(new RangeError(`Buffer ${resource} limit exceeded`), { code: "budgetExceeded" });
  };
  const encoding = (value: unknown): string => {
    if (value === undefined || value === "") return "utf8";
    if (typeof value !== "string" || !isByteEncoding(value)) throw new TypeError("Unknown Buffer encoding");
    return value;
  };
  return {
    encode: declare((value: unknown, selected: unknown) => {
      if (typeof value !== "string") throw new TypeError("Buffer input must be a string");
      const codec = encoding(selected);
      if (byteLength(value, codec) > limits.arrayLength) exceeded("arrayLength");
      return Array.from(encodeBytes(value, codec));
    }, "read-side-effect"),
    decode: declare((value: unknown, selected: unknown) => {
      if (!Array.isArray(value)) throw new TypeError("Buffer bytes must be an array");
      if (value.length > limits.arrayLength) exceeded("arrayLength");
      if (!value.every(byte => typeof byte === "number" && Number.isInteger(byte) && byte >= 0 && byte <= 255)) throw new TypeError("Invalid Buffer byte");
      const result = decodeBytes(encodeBytes(value), encoding(selected));
      if (result.length > limits.stringLength) exceeded("stringLength");
      return result;
    }, "read-side-effect"),
    isEncoding: declare((value: unknown) => typeof value === "string" && isByteEncoding(value), "read-side-effect"),
    byteLength: declare((value: unknown, selected: unknown) => {
      if (typeof value !== "string") throw new TypeError("Buffer input must be a string");
      return byteLength(value, typeof selected === "string" && isByteEncoding(selected) ? selected : "utf8");
    }, "read-side-effect"),
  };
}
