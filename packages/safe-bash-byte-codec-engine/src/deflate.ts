import {byteCodecRuntime, type Exports} from "./runtime.js";

const cleanup = /* @__PURE__ */ new FinalizationRegistry<number>(pointer => byteCodecRuntime().codec_deflate_destroy(pointer));

/** Bounded production-compatible encoding; window bits select raw (-15), zlib (15), or gzip (31). */
export class RustDeflater {
  readonly #wasm: Exports;
  #pointer: number;

  constructor(bits: number, level = 6) {
    if (![-15, 15, 31].includes(bits)) throw new RangeError("Invalid deflate window bits");
    if (!Number.isInteger(level) || level < -1 || level > 9) throw new RangeError("Invalid compression level");
    this.#wasm = byteCodecRuntime();
    this.#pointer = this.#wasm.codec_deflate_create(level, bits);
    cleanup.register(this, this.#pointer, this);
  }

  push(input: Uint8Array, output: Uint8Array, final = false): {read: number; written: number; status: number; message: string} {
    if (!this.#pointer) throw new Error("Deflater is closed");
    for (const bytes of [input, output]) {
      if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
    }
    const bytes = input.subarray(0, 65536);
    new Uint8Array(this.#wasm.memory.buffer, this.#wasm.lzw_input(), bytes.length).set(bytes);
    const status = this.#wasm.codec_deflate_push(this.#pointer, bytes.length, Math.min(output.length, 65536), final && bytes.length === input.length);
    const read = this.#wasm.codec_deflate_read(this.#pointer), written = this.#wasm.codec_deflate_written(this.#pointer);
    output.set(new Uint8Array(this.#wasm.memory.buffer, this.#wasm.codec_decode_output(), written));
    return {read, written, status, message: status === -2 ? "stream error" : ""};
  }

  close(): void {
    if (this.#pointer) {
      cleanup.unregister(this);
      this.#wasm.codec_deflate_destroy(this.#pointer);
      this.#pointer = 0;
    }
  }
}
