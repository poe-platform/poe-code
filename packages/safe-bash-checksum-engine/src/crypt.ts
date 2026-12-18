import {yieldTurn} from "safe-bash-contracts/yield";
import {checksumRuntime} from "./runtime.js";
import type {CommandContext} from "safe-bash-contracts";

/** Return OpenSSL's complete password hash, retaining raw salt bytes. */
export async function formatCryptPassword(mode: string, password: Uint8Array, salt: Uint8Array, maxIterations: number, context: Pick<CommandContext, "signal" | "registerCleanup">): Promise<Uint8Array> {
  if (!["1", "apr1", "aixmd5", "5", "6"].includes(mode)) throw new RangeError("unsupported password hash format");
  if (!Number.isSafeInteger(maxIterations) || maxIterations < 1) throw new RangeError("invalid maximum crypt rounds");
  for (const bytes of [password, salt]) {
    if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
  }
  const length = password.length + salt.length;
  if (length > 0xffffffff) throw new RangeError("password input exceeds supported size");
  context.signal.throwIfAborted();
  const wasm = checksumRuntime();
  let state = 0, closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    if (state) { wasm.crypt_destroy(state); state = 0; }
  };
  const checkOpen = (): void => {
    context.signal.throwIfAborted();
    if (closed) throw new Error("password operation is closed");
  };
  context.registerCleanup?.(close);
  try {
    checkOpen();
    const input = wasm.crypt_allocate(length);
    try {
      const bytes = new Uint8Array(wasm.memory.buffer, input, length);
      bytes.set(password); bytes.set(salt, password.length);
    } catch (error) { wasm.crypt_release(input, length); throw error; }
    state = wasm.crypt_create_formatted(input, length, password.length, mode === "apr1" ? 2 : mode === "aixmd5" ? 3 : Number(mode), Math.min(maxIterations, 999999999));
    if (!state) throw new Error(new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), wasm.crypt_error_length())));
    let remaining: number;
    do {
      checkOpen();
      remaining = wasm.crypt_advance(state);
      await yieldTurn(context.signal);
    } while (remaining);
    checkOpen();
    const size = wasm.crypt_finish_formatted(state);
    const output = new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), size);
    const result = output.slice();
    output.fill(0);
    return result;
  } finally { close(); }
}

/** Return the encoded digest portion of MD5-crypt or SHA-crypt. */
export async function cryptPassword(mode: string, password: Uint8Array, salt: Uint8Array, rounds: number, signal: AbortSignal): Promise<string> {
  const algorithm = mode === "apr1" ? 2 : mode === "aixmd5" ? 3 : Number(mode);
  if (!["1", "apr1", "aixmd5", "5", "6"].includes(mode)) throw new RangeError("unsupported password hash format");
  if (!Number.isSafeInteger(rounds) || rounds < 1 || rounds > 0xffffffff) throw new RangeError("invalid crypt rounds");
  signal.throwIfAborted();
  const wasm = checksumRuntime();
  const length = password.length + salt.length;
  const input = wasm.crypt_allocate(length);
  try {
    const bytes = new Uint8Array(wasm.memory.buffer, input, length);
    bytes.set(password);
    bytes.set(salt, password.length);
  } catch (error) { wasm.crypt_release(input, length); throw error; }
  const state = wasm.crypt_create(input, length, password.length, algorithm);
  try {
    for (let remaining = rounds; remaining > 0;) {
      const count = Math.min(remaining, 256);
      wasm.crypt_rounds(state, count);
      remaining -= count;
      await yieldTurn(signal);
    }
    const size = wasm.crypt_finish(state);
    const output = new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), size);
    const result = new TextDecoder().decode(output);
    output.fill(0);
    return result;
  } finally { wasm.crypt_destroy(state); }
}
