import {checksumRuntime} from "./runtime.js";

/** Sign up to 65504 message bytes with a 32-byte Ed25519 seed. */
export function signEd25519(message: Uint8Array, seed: Uint8Array): Uint8Array {
  for (const bytes of [message, seed]) {
    if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
  }
  if (seed.length !== 32) throw new RangeError("Invalid Ed25519 seed length");
  if (message.length > 65504) throw new RangeError("Invalid Ed25519 message length");
  const wasm = checksumRuntime();
  try {
    const buffer = new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536);
    buffer.set(message);
    buffer.set(seed, 65504);
    wasm.ed25519_sign(message.length);
    return new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 64).slice();
  } finally { new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536).fill(0); }
}
