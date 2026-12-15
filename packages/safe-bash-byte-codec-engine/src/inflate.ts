import {byteCodecRuntime, type Exports} from "./runtime.js";

const cleanup = /* @__PURE__ */ new FinalizationRegistry<{pointer: number; release: (() => void) | undefined}>(state => {
  byteCodecRuntime().codec_inflate_destroy(state.pointer);
  state.release?.();
});
const text = /* @__PURE__ */ new TextDecoder();

/** Bounded zlib-compatible steps; window bits select raw (-15), zlib (15), gzip (31), or automatic (47) framing. */
export class RustInflater {
  readonly #wasm: Exports;
  #pointer: number;
  readonly #release: (() => void) | undefined;
  #started = false;
  #gzip = false;

  constructor(bits: number, memoryBudget?: {reserve(bytes: number): () => void}) {
    if (![-15, 15, 31, 47].includes(bits)) throw new RangeError("Invalid inflate window bits");
    this.#wasm = byteCodecRuntime();
    this.#release = memoryBudget?.reserve(this.#wasm.codec_inflate_memory_bytes());
    try { this.#pointer = this.#wasm.codec_inflate_create(bits); }
    catch (error) { this.#release?.(); throw error; }
    cleanup.register(this, {pointer: this.#pointer, release: this.#release}, this);
  }

  get gzip(): boolean { return this.#gzip; }

  push(input: Uint8Array, output: Uint8Array): {read: number; written: number; status: number; message: string; dictionaryId?: number} {
    if (!this.#pointer) throw new Error("Inflater is closed");
    for (const bytes of [input, output]) {
      if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
    }
    const bytes = input.subarray(0, 65536);
    new Uint8Array(this.#wasm.memory.buffer, this.#wasm.lzw_input(), bytes.length).set(bytes);
    const status = this.#wasm.codec_inflate_push(this.#pointer, bytes.length, Math.min(output.length, 65536));
    const read = this.#wasm.codec_inflate_read(this.#pointer), written = this.#wasm.codec_inflate_written(this.#pointer);
    if (!this.#started && read) { this.#gzip = bytes[0] === 31; this.#started = true; }
    output.set(new Uint8Array(this.#wasm.memory.buffer, this.#wasm.codec_decode_output(), written));
    const message = text.decode(new Uint8Array(this.#wasm.memory.buffer, this.#wasm.codec_inflate_message(this.#pointer), this.#wasm.codec_inflate_message_length(this.#pointer)));
    if (status === 2) return {read, written, status, message, dictionaryId: this.#wasm.codec_inflate_dictionary_id(this.#pointer) >>> 0};
    return {read, written, status, message};
  }

  /** Supply at most 64 KiB of preset history. Returns zlib status: 0 accepted, -3 mismatch, -2 invalid state. */
  setDictionary(dictionary: Uint8Array): number {
    if (!this.#pointer) throw new Error("Inflater is closed");
    if (!ArrayBuffer.isView(dictionary) || Object.prototype.toString.call(dictionary) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
    if (dictionary.length > 65536) throw new RangeError("Inflate dictionary exceeds 64 KiB");
    new Uint8Array(this.#wasm.memory.buffer, this.#wasm.lzw_input(), dictionary.length).set(dictionary);
    return this.#wasm.codec_inflate_set_dictionary(this.#pointer, dictionary.length);
  }

  reset(): void {
    if (!this.#pointer) throw new Error("Inflater is closed");
    this.#wasm.codec_inflate_reset(this.#pointer);
    this.#started = false;
    this.#gzip = false;
  }

  close(): void {
    if (this.#pointer) {
      cleanup.unregister(this);
      this.#wasm.codec_inflate_destroy(this.#pointer);
      this.#pointer = 0;
      this.#release?.();
    }
  }
}
