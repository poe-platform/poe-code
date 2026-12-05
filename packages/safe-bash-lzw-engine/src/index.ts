import {lzwRuntime, type Exports} from "./runtime.js";

const cleanup = /* @__PURE__ */ new FinalizationRegistry<number>(pointer => lzwRuntime().lzw_destroy(pointer));
const decodeCleanup = /* @__PURE__ */ new FinalizationRegistry<number>(pointer => lzwRuntime().lzw_decode_destroy(pointer));

export enum LzwStatus { Input, Output, End, Invalid }

/** Bounded decoding into caller-owned buffers. Each push transfers at most 64 KiB. */
export class RustLzwDecoder {
  #wasm: Exports;
  #pointer: number;

  constructor(earlyChange = 1) {
    this.#wasm = lzwRuntime();
    this.#pointer = this.#wasm.lzw_decode_create(earlyChange);
    decodeCleanup.register(this, this.#pointer, this);
  }

  push(input: Uint8Array, output: Uint8Array): {read: number; written: number; status: LzwStatus} {
    if (!this.#pointer) throw new Error("LZW decoder is closed");
    for (const bytes of [input, output]) {
      if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
    }
    const bytes = input.subarray(0, 65536);
    new Uint8Array(this.#wasm.memory.buffer, this.#wasm.lzw_input(), bytes.length).set(bytes);
    const status = this.#wasm.lzw_decode_push(this.#pointer, bytes.length, Math.min(output.length, 65536));
    const read = this.#wasm.lzw_decode_read(this.#pointer), written = this.#wasm.lzw_decode_written(this.#pointer);
    output.set(new Uint8Array(this.#wasm.memory.buffer, this.#wasm.lzw_decode_output(), written));
    return {read, written, status};
  }

  close(): void {
    if (this.#pointer) {
      decodeCleanup.unregister(this);
      this.#wasm.lzw_decode_destroy(this.#pointer);
      this.#pointer = 0;
    }
  }
}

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
