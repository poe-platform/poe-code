import {checksumRuntime, type Exports} from "./runtime.js";

const cleanup = /* @__PURE__ */ new FinalizationRegistry<number>(pointer => checksumRuntime().aes_destroy(pointer));

/** Shared Rust AES with the WinZip little-endian counter convention. */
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

  destroy(): void {
    if (this.#pointer) {
      cleanup.unregister(this);
      this.#runtime.aes_destroy(this.#pointer);
      this.#pointer = 0;
    }
  }
}
