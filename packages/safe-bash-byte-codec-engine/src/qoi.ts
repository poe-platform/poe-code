import {byteCodecRuntime, type Exports} from "./runtime.js";

const cleanup = /* @__PURE__ */ new FinalizationRegistry<number>(pointer => byteCodecRuntime().codec_qoi_destroy(pointer));
const decodeCleanup = /* @__PURE__ */ new FinalizationRegistry<number>(pointer => byteCodecRuntime().codec_qoi_decode_destroy(pointer));

/** Decode QOI opcodes and their end marker, stopping before trailing data. */
export class RustQoiDecoder {
  readonly #wasm: Exports;
  #pointer: number;
  #active = false;
  #done = false;

  constructor(count: number, alpha: boolean) {
    if (!Number.isSafeInteger(count) || count <= 0) throw new RangeError("Invalid QOI pixel count");
    this.#wasm = byteCodecRuntime();
    this.#pointer = this.#wasm.codec_qoi_decode_create(count, alpha);
    decodeCleanup.register(this, this.#pointer, this);
  }

  get done(): boolean {return this.#done;}

  *push(bytes: Uint8Array, final = false): Generator<Uint8Array> {
    if (!this.#pointer) throw new Error("QOI decoder is closed");
    if (this.#active) throw new Error("QOI push is already active");
    if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
    this.#active = true;
    let drained = false;
    try {
      let offset = 0;
      for (;;) {
        if (!this.#pointer) throw new Error("QOI decoder is closed");
        const input = bytes.subarray(offset, offset + 4096);
        new Uint8Array(this.#wasm.memory.buffer, this.#wasm.lzw_input(), input.length).set(input);
        const status = this.#wasm.codec_qoi_decode_push(this.#pointer, input.length);
        if (status < 0) throw new Error(status === -1 ? "Invalid QOI run" : "Invalid QOI end marker");
        offset += this.#wasm.codec_qoi_decode_read(this.#pointer);
        const written = this.#wasm.codec_qoi_decode_written(this.#pointer);
        this.#done = status === 1;
        if (written) yield new Uint8Array(new Uint8Array(this.#wasm.memory.buffer, this.#wasm.codec_decode_output(), written));
        if (this.#done || (offset === bytes.length && written < 4096)) break;
      }
      if (final && !this.#done) throw new Error("Truncated QOI pixels or end marker");
      drained = true;
    } finally {
      this.#active = false;
      if (final || this.#done || !drained) this.close();
    }
  }

  close(): void {
    if (this.#pointer) {
      decodeCleanup.unregister(this);
      this.#wasm.codec_qoi_decode_destroy(this.#pointer);
      this.#pointer = 0;
    }
  }
}

/** Encode complete RGBA pixels as bounded QOI opcode chunks, without framing. */
export class RustQoiEncoder {
  readonly #wasm: Exports;
  #pointer: number;
  #active = false;

  constructor(alpha: boolean) {
    this.#wasm = byteCodecRuntime();
    this.#pointer = this.#wasm.codec_qoi_create(alpha);
    cleanup.register(this, this.#pointer, this);
  }

  *push(bytes: Uint8Array, final = false): Generator<Uint8Array> {
    if (!this.#pointer) throw new Error("QOI encoder is closed");
    if (this.#active) throw new Error("QOI push is already active");
    if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
    if (bytes.length % 4) throw new RangeError("Expected complete RGBA pixels");
    this.#active = true;
    let drained = false;
    try {
      for (let offset = 0;; offset += 16384) {
        if (!this.#pointer) throw new Error("QOI encoder is closed");
        const input = bytes.subarray(offset, offset + 16384);
        new Uint8Array(this.#wasm.memory.buffer, this.#wasm.lzw_input(), input.length).set(input);
        const last = offset + input.length === bytes.length;
        const length = this.#wasm.codec_qoi_push(this.#pointer, input.length, final && last);
        if (length) yield new Uint8Array(new Uint8Array(this.#wasm.memory.buffer, this.#wasm.codec_qoi_output(this.#pointer), length));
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
      this.#wasm.codec_qoi_destroy(this.#pointer);
      this.#pointer = 0;
    }
  }
}
