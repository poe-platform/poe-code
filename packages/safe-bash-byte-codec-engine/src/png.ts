import {byteCodecRuntime, type Exports} from "./runtime.js";

/** Filter one row in place. Filter 5 chooses the smallest signed-residual score. */
export function filterPngRow(row: Uint8Array, previous: Uint8Array, stride: number, filter: number): number {
  if (!Number.isInteger(stride) || stride < 1 || stride > 8) throw new RangeError("Invalid PNG pixel stride");
  if (!Number.isInteger(filter) || filter < 0 || filter > 5) throw new RangeError("Invalid PNG row filter");
  for (const bytes of [row, previous]) {
    if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
  }
  const wasm = byteCodecRuntime();
  const transfer = (offset: number, length: number) => {
    const start = Math.max(0, offset - 8), padding = 8 - (offset - start);
    const input = new Uint8Array(wasm.memory.buffer, wasm.lzw_input(), length + 8);
    input.fill(0, 0, 8);
    input.set(row.subarray(start, offset + length), padding);
    const above = new Uint8Array(wasm.memory.buffer, wasm.codec_decode_output(), length + 8);
    above.fill(0);
    above.set(previous.subarray(start, offset + length), padding);
  };
  if (filter === 5) {
    filter = 0;
    for (let offset = 0; offset < row.length; offset += 65528) {
      const length = Math.min(65528, row.length - offset);
      transfer(offset, length);
      filter = wasm.codec_png_score(length, stride, offset === 0);
    }
  }
  for (let end = row.length; end > 0 && filter !== 0;) {
    const offset = Math.max(0, end - 65528), length = end - offset;
    transfer(offset, length);
    wasm.codec_png_filter(length, stride, filter);
    row.subarray(offset, end).set(new Uint8Array(wasm.memory.buffer, wasm.lzw_input() + 8, length));
    end = offset;
  }
  return filter;
}

const cleanup = /* @__PURE__ */ new FinalizationRegistry<number>(pointer => byteCodecRuntime().codec_png_destroy(pointer));

/** Reconstruct one PNG row in place, retaining only its eight-byte predictor history. */
export class RustPngRowDecoder {
  readonly #wasm: Exports;
  #pointer: number;

  constructor(stride: number, filter: number) {
    if (!Number.isInteger(stride) || stride < 1 || stride > 8) throw new RangeError("Invalid PNG pixel stride");
    if (!Number.isInteger(filter) || filter < 0 || filter > 4) throw new RangeError("Invalid PNG row filter");
    this.#wasm = byteCodecRuntime();
    this.#pointer = this.#wasm.codec_png_create(stride, filter);
    cleanup.register(this, this.#pointer, this);
  }

  push(row: Uint8Array, previous: Uint8Array): void {
    if (!this.#pointer) throw new Error("PNG row decoder is closed");
    for (const bytes of [row, previous]) {
      if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
    }
    for (let offset = 0; offset < row.length; offset += 65528) {
      const bytes = row.subarray(offset, offset + 65528);
      const above = previous.subarray(offset, offset + bytes.length);
      new Uint8Array(this.#wasm.memory.buffer, this.#wasm.lzw_input() + 8, bytes.length).set(bytes);
      new Uint8Array(this.#wasm.memory.buffer, this.#wasm.codec_decode_output() + 8, above.length).set(above);
      this.#wasm.codec_png_push(this.#pointer, bytes.length, above.length);
      bytes.set(new Uint8Array(this.#wasm.memory.buffer, this.#wasm.lzw_input() + 8, bytes.length));
    }
  }

  close(): void {
    if (this.#pointer) {
      cleanup.unregister(this);
      this.#wasm.codec_png_destroy(this.#pointer);
      this.#pointer = 0;
    }
  }
}
