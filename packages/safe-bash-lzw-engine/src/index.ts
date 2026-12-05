import {lzwRuntime, type Exports} from "./runtime.js";

const cleanup = /* @__PURE__ */ new FinalizationRegistry<number>(pointer => lzwRuntime().lzw_destroy(pointer));

/** Streaming TIFF/PDF early-change LZW. Close when abandoning an input stream. */
export class RustLzwEncoder {
  #wasm: Exports;
  #pointer: number;
  #chunkSize: number;
  #active = false;

  constructor(chunkSize = 65536) {
    if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0) throw new RangeError("Invalid LZW chunk size");
    this.#chunkSize = Math.min(chunkSize, 65536);
    this.#wasm = lzwRuntime();
    this.#pointer = this.#wasm.lzw_create();
    cleanup.register(this, this.#pointer, this);
  }

  *push(bytes: Uint8Array, final = false): Generator<Uint8Array> {
    if (!this.#pointer) throw new Error("LZW encoder is closed");
    if (this.#active) throw new Error("LZW push is already active");
    if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
    this.#active = true;
    let drained = false;
    try {
      for (let offset = 0;; offset += 65536) {
        if (!this.#pointer) throw new Error("LZW encoder is closed");
        const input = bytes.subarray(offset, offset + 65536);
        new Uint8Array(this.#wasm.memory.buffer, this.#wasm.lzw_input(), input.length).set(input);
        const last = offset + input.length === bytes.length;
        const length = this.#wasm.lzw_push(this.#pointer, input.length, final && last);
        for (let at = 0; at < length; at += this.#chunkSize) {
          if (!this.#pointer) throw new Error("LZW encoder is closed");
          const count = Math.min(this.#chunkSize, length - at);
          yield new Uint8Array(new Uint8Array(this.#wasm.memory.buffer, this.#wasm.lzw_output(this.#pointer) + at, count));
        }
        if (last) break;
      }
      drained = true;
    } finally {
      this.#active = false;
      if (final || !drained) this.close();
    }
  }

  close(): void {
    if (this.#pointer) {
      cleanup.unregister(this);
      this.#wasm.lzw_destroy(this.#pointer);
      this.#pointer = 0;
    }
  }
}
