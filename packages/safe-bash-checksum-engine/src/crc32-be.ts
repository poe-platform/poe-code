import {checksumRuntime} from "./runtime.js";

/** Non-reflected CRC32 without a final XOR. MPEG-2 starts at 0xffffffff;
 * Ogg and NUT start at zero. Continue chunks with the previous result. */
export function crc32Be(bytes: Uint8Array, previous = 0): number {
  if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
  let value = previous >>> 0;
  if (!bytes.length) return value;
  const wasm = checksumRuntime();
  const buffer = new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), Math.min(bytes.length, 65536));
  for (let offset = 0; offset < bytes.length; offset += buffer.length) {
    const part = bytes.subarray(offset, offset + buffer.length);
    buffer.set(part);
    value = wasm.checksum_crc32_be(part.length, value) >>> 0;
  }
  return value;
}
