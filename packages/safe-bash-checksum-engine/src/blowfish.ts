import {checksumRuntime, type Exports} from "./runtime.js";

const cleanup = /* @__PURE__ */ new FinalizationRegistry<number>(pointer => checksumRuntime().blowfish_destroy(pointer));

/** ODF Blowfish CFB8/CFB64. Transforms owned buffers in place across calls. */
export class RustBlowfishCfb {
  #pointer: number;
  readonly #runtime: Exports;

  constructor(key: Uint8Array, iv: Uint8Array, feedbackBytes: 1 | 8 = 1, decrypt = false) {
    for (const bytes of [key, iv]) {
      if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
    }
    if (key.length < 4 || key.length > 56 || iv.length !== 8 || ![1, 8].includes(feedbackBytes)) throw new TypeError("Invalid ODF Blowfish profile");
    const wasm = this.#runtime = checksumRuntime();
    const buffer = new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536);
    buffer.set(key);
    buffer.set(iv, 65528);
    this.#pointer = wasm.blowfish_create(key.length, feedbackBytes, decrypt);
    cleanup.register(this, this.#pointer, this);
  }

  transform(bytes: Uint8Array): void {
    if (!this.#pointer) throw new Error("Blowfish key has been destroyed");
    if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
    const wasm = this.#runtime;
    const buffer = new Uint8Array(wasm.memory.buffer, wasm.checksum_buffer(), 65536);
    try {
      for (let at = 0; at < bytes.length; at += buffer.length) {
        const part = bytes.subarray(at, at + buffer.length);
        buffer.set(part);
        wasm.blowfish_transform(this.#pointer, part.length);
        part.set(buffer.subarray(0, part.length));
      }
    } finally {buffer.fill(0, 0, Math.min(bytes.length, buffer.length));}
  }

  destroy(): void {
    if (this.#pointer) {
      cleanup.unregister(this);
      this.#runtime.blowfish_destroy(this.#pointer);
      this.#pointer = 0;
    }
  }
}
