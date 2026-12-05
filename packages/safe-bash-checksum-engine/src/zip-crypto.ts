import {checksumRuntime, type Exports} from "./runtime.js";

const cleanup = /* @__PURE__ */ new FinalizationRegistry<number>(pointer => checksumRuntime().zip_crypto_destroy(pointer));

/** Traditional PKZIP transformation; callers validate encryption headers and CRCs. */
export class RustZipCrypto {
  #pointer: number;
  readonly #runtime: Exports;

  constructor() {
    this.#runtime = checksumRuntime();
    this.#pointer = this.#runtime.zip_crypto_create();
    cleanup.register(this, this.#pointer, this);
  }

  updateKey(password: Uint8Array): void {
    if (!this.#pointer) throw new Error("ZIP key has been destroyed");
    if (!ArrayBuffer.isView(password) || Object.prototype.toString.call(password) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
    const wasm = this.#runtime;
    const buffer = new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536);
    try {
      for (let offset = 0; offset < password.length; offset += buffer.length) {
        const part = password.subarray(offset, offset + buffer.length);
        buffer.set(part);
        wasm.zip_crypto_key(this.#pointer, part.length);
      }
    } finally { buffer.fill(0); }
  }

  transform(input: Uint8Array, decode: boolean): Uint8Array {
    if (!this.#pointer) throw new Error("ZIP key has been destroyed");
    if (!ArrayBuffer.isView(input) || Object.prototype.toString.call(input) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
    const wasm = this.#runtime, output = new Uint8Array(input.length);
    const buffer = new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536);
    try {
      for (let offset = 0; offset < input.length; offset += buffer.length) {
        const part = input.subarray(offset, offset + buffer.length);
        buffer.set(part);
        wasm.zip_crypto_transform(this.#pointer, part.length, decode);
        output.set(buffer.subarray(0, part.length), offset);
      }
      return output;
    } catch (error) { output.fill(0); throw error; }
    finally { buffer.fill(0); }
  }

  destroy(): void {
    if (this.#pointer) {
      cleanup.unregister(this);
      this.#runtime.zip_crypto_destroy(this.#pointer);
      this.#pointer = 0;
    }
  }
}
