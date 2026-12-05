import {checksumRuntime} from "./runtime.js";

export interface Rc4State { s: Uint8Array; x: number; y: number }

/** Legacy PDF/XLS interoperability. The caller owns and may erase this state. */
export function createRc4State(key: Uint8Array): Rc4State {
  if (!ArrayBuffer.isView(key) || Object.prototype.toString.call(key) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
  const wasm = checksumRuntime();
  const buffer = new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536);
  try {
    const part = key.subarray(0, 256);
    buffer.set(part);
    wasm.rc4_init(part.length);
    return {s: new Uint8Array(buffer.subarray(65280)), x: 0, y: 0};
  } finally { buffer.fill(0, 0, Math.min(key.length, 256)); buffer.fill(0, 65280); }
}

/** Transform an owned byte window in place, continuing the supplied stream. */
export function xorRc4(bytes: Uint8Array, state: Rc4State): void {
  if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
  if (state.s.length !== 256) throw new RangeError("Expected a 256-byte RC4 permutation");
  const wasm = checksumRuntime();
  const buffer = new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536);
  try {
    buffer.set(state.s, 65280);
    for (let offset = 0; offset < bytes.length; offset += 65280) {
      const part = bytes.subarray(offset, offset + 65280);
      buffer.set(part);
      const counters = wasm.rc4_xor(part.length, state.x, state.y);
      state.x = counters & 255;
      state.y = counters >>> 8;
      part.set(buffer.subarray(0, part.length));
    }
    state.s.set(buffer.subarray(65280));
  } finally { buffer.fill(0, 0, Math.min(bytes.length, 65280)); buffer.fill(0, 65280); }
}
