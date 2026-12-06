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

/** Sign message bytes through bounded transfer buffers with a 32-byte Ed25519 seed. */
export function signEd25519(message: Uint8Array, seed: Uint8Array): Uint8Array {
  for (const bytes of [message, seed]) {
    if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
  }
  if (seed.length !== 32) throw new RangeError("Invalid Ed25519 seed length");
  const wasm = checksumRuntime();
  let pointer = 0;
  try {
    new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 32).set(seed);
    pointer = wasm.ed25519_sign_create();
    for (let pass = 0; pass < 2; pass++) {
      for (let offset = 0; offset < message.length; offset += 65536) {
        const part = message.subarray(offset, offset + 65536);
        new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536).set(part);
        wasm.ed25519_sign_update(pointer, part.length);
      }
      if (pass === 0) wasm.ed25519_sign_challenge(pointer);
    }
    wasm.ed25519_sign_finish(pointer);
    return new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 64).slice();
  } finally {
    if (pointer) wasm.ed25519_sign_destroy(pointer);
    new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536).fill(0);
  }
}

/** Verify message bytes through bounded transfer buffers with a 32-byte public key and a 64-byte signature. */
export function verifyEd25519(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean {
  for (const bytes of [signature, message, publicKey]) {
    if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
  }
  if (signature.length !== 64 || publicKey.length !== 32) return false;
  const wasm = checksumRuntime();
  let pointer = 0;
  try {
    const buffer = new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536);
    buffer.set(signature);
    buffer.set(publicKey, 64);
    pointer = wasm.ed25519_verify_create();
    if (!pointer) return false;
    for (let offset = 0; offset < message.length; offset += 65536) {
      const part = message.subarray(offset, offset + 65536);
      new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536).set(part);
      wasm.ed25519_verify_update(pointer, part.length);
    }
    return wasm.ed25519_verify_finish(pointer) !== 0;
  } finally {
    if (pointer) wasm.ed25519_verify_destroy(pointer);
    new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536).fill(0);
  }
}
