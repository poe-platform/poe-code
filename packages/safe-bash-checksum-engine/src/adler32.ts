import {checksumRuntime} from "./runtime.js";

/** Adler-32, continuing from a completed checksum (one for the first chunk). */
export function adler32(bytes: Uint8Array, previous = 1): number {
  if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
  const wasm = checksumRuntime();
  const buffer = new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536);
  let value = previous >>> 0;
  let offset = 0;
  do {
    const part = bytes.subarray(offset, offset + buffer.length);
    buffer.set(part);
    value = wasm.checksum_adler32(part.length, value) >>> 0;
    offset += buffer.length;
  } while (offset < bytes.length);
  return value;
}
