import {byteCodecRuntime, type Exports} from "./runtime.js";

const cleanup = /* @__PURE__ */ new FinalizationRegistry<number>(pointer => byteCodecRuntime().codec_qoi_destroy(pointer));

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
