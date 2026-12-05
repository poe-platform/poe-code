import {checksumRuntime, type Exports} from "./runtime.js";

const cleanup = /* @__PURE__ */ new FinalizationRegistry<number>(pointer => checksumRuntime().aes_destroy(pointer));

/** Shared Rust AES for CBC, big-endian CTR and WinZip's counter convention. */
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
