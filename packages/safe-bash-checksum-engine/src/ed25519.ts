import {checksumRuntime} from "./runtime.js";

/** Derive the 32-byte public key for an Ed25519 seed. */
export function deriveEd25519PublicKey(seed: Uint8Array): Uint8Array {
  if (!ArrayBuffer.isView(seed) || Object.prototype.toString.call(seed) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
  if (seed.length !== 32) throw new RangeError("Invalid Ed25519 seed length");
  const wasm = checksumRuntime();
  try {
    new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 32).set(seed);
    wasm.ed25519_public_key();
    return new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 32).slice();
  } finally { new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536).fill(0); }
}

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

/** Verify up to 65440 message bytes with a 32-byte public key and a 64-byte signature. */
export function verifyEd25519(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean {
  for (const bytes of [signature, message, publicKey]) {
    if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
  }
  if (signature.length !== 64 || publicKey.length !== 32) return false;
  if (message.length > 65440) throw new RangeError("Invalid Ed25519 message length");
  const wasm = checksumRuntime();
  try {
    const buffer = new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536);
    buffer.set(message);
    buffer.set(signature, 65440);
    buffer.set(publicKey, 65504);
    return wasm.ed25519_verify(message.length) !== 0;
  } finally { new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536).fill(0); }
}
