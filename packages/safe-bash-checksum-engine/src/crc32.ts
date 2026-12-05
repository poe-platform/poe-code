import {checksumRuntime} from "./runtime.js";

/** IEEE CRC32, continuing from a completed CRC (zero for the first chunk). */
export function crc32(bytes: Uint8Array, previous = 0): number {
  if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
  let value = previous >>> 0;
  if (!bytes.length) return value;
  const wasm = checksumRuntime();
  const buffer = new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536);
  for (let offset = 0; offset < bytes.length; offset += buffer.length) {
    const part = bytes.subarray(offset, offset + buffer.length);
    buffer.set(part);
    value = wasm.checksum_crc32(part.length, value) >>> 0;
  }
  return value;
}
