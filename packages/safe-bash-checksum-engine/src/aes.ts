import {yieldTurn} from "safe-bash-contracts/yield";
import {checksumRuntime, type Exports} from "./runtime.js";

const cleanup = /* @__PURE__ */ new FinalizationRegistry<number>(pointer => checksumRuntime().aes_destroy(pointer));

/** Shared Rust AES for CBC, GCM, big-endian CTR and WinZip's counter convention. */
export class RustAes {
  #pointer: number;
  readonly #runtime: Exports;

  constructor(key: Uint8Array) {
    if (!ArrayBuffer.isView(key) || Object.prototype.toString.call(key) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
    if (![16, 24, 32].includes(key.length)) throw new RangeError("Invalid AES key length");
    const wasm = this.#runtime = checksumRuntime();
    new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), key.length).set(key);
    this.#pointer = wasm.aes_create(key.length);
    cleanup.register(this, this.#pointer, this);
  }

  xorZipCtr(input: Uint8Array, position = 0): Uint8Array {
    if (!this.#pointer) throw new Error("AES key has been destroyed");
    if (!ArrayBuffer.isView(input) || Object.prototype.toString.call(input) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
    if (!Number.isSafeInteger(position) || position < 0 || input.length > Number.MAX_SAFE_INTEGER - position) throw new RangeError("Invalid AES input position");
    const wasm = this.#runtime, output = new Uint8Array(input.length);
    const buffer = new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536);
    try {
      for (let offset = 0; offset < input.length; offset += buffer.length) {
        const part = input.subarray(offset, offset + buffer.length);
        buffer.set(part);
        wasm.aes_zip_ctr(this.#pointer, part.length, BigInt(position + offset));
        output.set(buffer.subarray(0, part.length), offset);
      }
      return output;
    } catch (error) { output.fill(0); throw error; }
    finally { buffer.fill(0); }
  }

  /** Advance the big-endian counter, discarding unused bytes of the last block. */
  xorCtr(input: Uint8Array, counter: Uint8Array): Uint8Array {
    if (!ArrayBuffer.isView(input) || Object.prototype.toString.call(input) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
    const output = new Uint8Array(input);
    try { this.#transform(output, counter, "ctr"); return output; }
    catch (error) { output.fill(0); throw error; }
  }

  encryptCbc(input: Uint8Array, iv: Uint8Array, autoPad = true): Uint8Array {
    if (!ArrayBuffer.isView(input) || Object.prototype.toString.call(input) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
    if (!autoPad && input.length % 16) throw new Error("Invalid plaintext length for AES-CBC encryption");
    const padding = autoPad ? 16 - input.length % 16 : 0;
    const output = new Uint8Array(input.length + padding);
    try {
      output.set(input);
      output.fill(padding, input.length);
      this.#transform(output, iv, "cbc-encrypt");
      return output;
    } catch (error) { output.fill(0); throw error; }
  }

  decryptCbc(input: Uint8Array, iv: Uint8Array, autoPad = true): Uint8Array {
    if (!ArrayBuffer.isView(input) || Object.prototype.toString.call(input) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
    if (input.length % 16 || (autoPad && input.length === 0)) throw new Error("Invalid ciphertext length for AES-CBC decryption");
    const output = new Uint8Array(input);
    try {
      this.#transform(output, iv, "cbc-decrypt");
      if (!autoPad) return output;
      const padding = output[output.length - 1]!;
      if (padding < 1 || padding > 16) throw new Error("Invalid PKCS#7 padding");
      for (let i = output.length - padding; i < output.length; i++) {
        if (output[i] !== padding) throw new Error("Invalid PKCS#7 padding");
      }
      output.fill(0, output.length - padding);
      return output.subarray(0, output.length - padding);
    } catch (error) { output.fill(0); throw error; }
  }

  /** AES-GCM with a fresh 96-bit nonce, appended 128-bit tag and no additional data. */
  async encryptGcm(input: Uint8Array, nonce: Uint8Array, signal: AbortSignal): Promise<Uint8Array> {
    if (!ArrayBuffer.isView(input) || Object.prototype.toString.call(input) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
    if (input.length > 2 ** 36 - 32) throw new RangeError("Invalid GCM input length");
    signal.throwIfAborted();
    const output = new Uint8Array(input.length + 16);
    output.set(input);
    try { await this.#gcm(output, nonce, false, signal); return output; }
    catch (error) { output.fill(0); throw error; }
  }

  /** Verify the complete ciphertext before decrypting any bytes. */
  async decryptGcm(input: Uint8Array, nonce: Uint8Array, signal: AbortSignal): Promise<Uint8Array> {
    if (!ArrayBuffer.isView(input) || Object.prototype.toString.call(input) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
    if (input.length < 16 || input.length - 16 > 2 ** 36 - 32) throw new RangeError("Invalid GCM input length");
    signal.throwIfAborted();
    const output = new Uint8Array(input);
    try {
      await this.#gcm(output, nonce, true, signal);
      output.fill(0, output.length - 16);
      return output.subarray(0, output.length - 16);
    } catch (error) { output.fill(0); throw error; }
  }

  async #gcm(output: Uint8Array, nonce: Uint8Array, decrypt: boolean, signal: AbortSignal): Promise<void> {
    if (!this.#pointer) throw new Error("AES key has been destroyed");
    if (!ArrayBuffer.isView(nonce) || Object.prototype.toString.call(nonce) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
    if (nonce.length !== 12) throw new RangeError("Invalid GCM nonce length");
    const wasm = this.#runtime, length = output.length - 16;
    const counter = new Uint8Array(16);
    counter.set(nonce); counter[15] = 2;
    new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 12).set(nonce);
    const state = wasm.aes_gcm_create(this.#pointer);
    try {
      for (let offset = 0; offset < length; offset += 65520) {
        if (!this.#pointer) throw new Error("AES key has been destroyed");
        const part = output.subarray(offset, Math.min(offset + 65520, length));
        const buffer = new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536);
        try {
          buffer.set(part);
          if (!decrypt) {
            buffer.set(counter, 65520);
            wasm.aes_ctr(this.#pointer, part.length);
            counter.set(buffer.subarray(65520));
            part.set(buffer.subarray(0, part.length));
          }
          if (!wasm.aes_gcm_update(state, part.length)) throw new RangeError("Invalid GCM input length");
        } finally { buffer.fill(0); }
        await yieldTurn(signal);
      }
      if (!this.#pointer) throw new Error("AES key has been destroyed");
      const tag = new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 16);
      try {
        if (decrypt) tag.set(output.subarray(length));
        if (!wasm.aes_gcm_finish(state, decrypt)) throw new Error("GCM authentication failed");
        if (!decrypt) output.set(tag, length);
      } finally { tag.fill(0); }
      if (decrypt) {
        for (let offset = 0; offset < length; offset += 65520) {
          this.#transform(output.subarray(offset, Math.min(offset + 65520, length)), counter, "ctr");
          await yieldTurn(signal);
        }
      }
    } finally {
      new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536).fill(0);
      counter.fill(0);
      wasm.aes_gcm_destroy(state);
    }
  }

  #transform(bytes: Uint8Array, iv: Uint8Array, mode: "cbc-encrypt" | "cbc-decrypt" | "ctr"): void {
    if (!this.#pointer) throw new Error("AES key has been destroyed");
    if (!ArrayBuffer.isView(iv) || Object.prototype.toString.call(iv) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
    if (iv.length !== 16) throw new RangeError(`Invalid IV length: ${iv.length}`);
    const wasm = this.#runtime;
    const buffer = new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536);
    // The final block holds the chaining IV; the rest is aligned transfer space.
    const transfer = buffer.subarray(0, buffer.length - 16);
    try {
      buffer.set(iv, transfer.length);
      for (let offset = 0; offset < bytes.length; offset += transfer.length) {
        const part = bytes.subarray(offset, offset + transfer.length);
        transfer.set(part);
        if (mode === "ctr") wasm.aes_ctr(this.#pointer, part.length);
        else wasm.aes_cbc(this.#pointer, part.length, mode === "cbc-decrypt");
        part.set(transfer.subarray(0, part.length));
      }
      if (mode === "ctr") iv.set(buffer.subarray(transfer.length));
    } finally { buffer.fill(0); }
  }

  destroy(): void {
    if (this.#pointer) {
      cleanup.unregister(this);
      this.#runtime.aes_destroy(this.#pointer);
      this.#pointer = 0;
    }
  }
}
