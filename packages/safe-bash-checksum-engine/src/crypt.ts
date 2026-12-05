import {yieldTurn} from "safe-bash-contracts/yield";
import {checksumRuntime} from "./runtime.js";

/** Return the encoded digest portion of MD5-crypt or SHA-crypt. */
export async function cryptPassword(mode: string, password: Uint8Array, salt: Uint8Array, rounds: number, signal: AbortSignal): Promise<string> {
  const algorithm = mode === "apr1" ? 2 : Number(mode);
  if (!["1", "apr1", "5", "6"].includes(mode)) throw new RangeError("unsupported password hash format");
  if (!Number.isSafeInteger(rounds) || rounds < 1 || rounds > 0xffffffff) throw new RangeError("invalid crypt rounds");
  signal.throwIfAborted();
  const wasm = checksumRuntime();
  const length = password.length + salt.length;
  const input = wasm.crypt_allocate(length);
  const bytes = new Uint8Array(wasm.memory.buffer, input, length);
  bytes.set(password);
  bytes.set(salt, password.length);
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
