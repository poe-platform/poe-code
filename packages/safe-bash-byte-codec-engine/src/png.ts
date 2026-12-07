import {byteCodecRuntime, type Exports} from "./runtime.js";

/** Nonempty scanline passes in PNG stream order, using the shared Rust layout. */
export function pngPasses(width: number, height: number, interlaced: boolean): {x: number; y: number; dx: number; dy: number; width: number; height: number}[] {
  for (const value of [width, height]) {
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) throw new RangeError("Invalid PNG dimensions");
  }
  const wasm = byteCodecRuntime(), count = wasm.codec_png_passes(width, height, interlaced);
  const values = new DataView(wasm.memory.buffer, wasm.codec_decode_output(), count * 24);
  return Array.from({length: count}, (_, i) => ({
    x: values.getUint32(i * 24, true), y: values.getUint32(i * 24 + 4, true),
    dx: values.getUint32(i * 24 + 8, true), dy: values.getUint32(i * 24 + 12, true),
    width: values.getUint32(i * 24 + 16, true), height: values.getUint32(i * 24 + 20, true)
  }));
}

/** Reconstruct a complete row with bounded transfers, including wide PDF pixels. */
export function unfilterPngRow(row: Uint8Array, previous: Uint8Array, stride: number, filter: number): void {
  if (!Number.isSafeInteger(stride) || stride < 1) throw new RangeError("Invalid PNG pixel stride");
  if (!Number.isInteger(filter) || filter < 0 || filter > 4) throw new RangeError("Invalid PNG row filter");
  for (const bytes of [row, previous]) {
    if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
  }
  if (!row.length || filter === 0) return;
  const wasm = byteCodecRuntime();
  for (let offset = 0; offset < row.length; offset += 32768) {
    const length = Math.min(32768, row.length - offset), prefix = Math.min(stride, length);
    // A stride wider than this chunk only refers to earlier chunks. Place that
    // left window directly before the current bytes and use the shorter stride.
    const start = Math.max(0, offset - stride), end = Math.max(0, offset - stride + prefix);
    for (const [source, pointer] of [[row, wasm.lzw_input()], [previous, wasm.codec_decode_output()]] as const) {
      const buffer = new Uint8Array(wasm.memory.buffer, pointer, prefix + length);
      buffer.fill(0);
      if (end > start) buffer.set(source.subarray(start, end), Math.max(0, stride - offset));
      buffer.set(source.subarray(offset, offset + length), prefix);
    }
    wasm.codec_png_unfilter(length, prefix, filter);
    row.subarray(offset, offset + length).set(new Uint8Array(wasm.memory.buffer, wasm.lzw_input() + prefix, length));
  }
}

/** Expand a row into RGBA views, preserving gaps between Adam7 pass pixels. */
export function writePngPixels(row: Uint8Array, rgba: Uint8Array, depth: number, color: number,
  palette?: Uint8Array, transparency?: Uint8Array, rgba16?: Uint16Array, stride = 1): void {
  const channels = color === 0 || color === 3 ? 1 : color === 2 ? 3 : color === 4 ? 2 : color === 6 ? 4 : 0;
  if (!channels || ![1, 2, 4, 8, 16].includes(depth) || color === 3 && depth === 16 || color !== 0 && color !== 3 && depth < 8) throw new RangeError("Unsupported PNG encoding");
  if (!Number.isInteger(stride) || stride < 1 || stride > 8 || rgba.length % 4 || rgba.length && (rgba.length / 4 - 1) % stride
    || rgba16 && rgba16.length < rgba.length) throw new RangeError("Invalid PNG pixel output");
  const count = rgba.length ? (rgba.length / 4 - 1) / stride + 1 : 0;
  const bits = channels * depth;
  if (row.length < Math.ceil(count * bits / 8)) throw new Error("Truncated PNG image data");
  const wasm = byteCodecRuntime();
  const paletteLength = Math.min(palette?.length ?? 0, 768), transparencyLength = Math.min(transparency?.length ?? 0, 256);
  if (paletteLength) new Uint8Array(wasm.memory.buffer, wasm.lzw_input() + 64512, paletteLength).set(palette!.subarray(0, paletteLength));
  if (transparencyLength) new Uint8Array(wasm.memory.buffer, wasm.lzw_input() + 65280, transparencyLength).set(transparency!.subarray(0, transparencyLength));
  for (let start = 0; start < count; start += 4096) {
    const pixels = Math.min(4096, count - start), length = Math.ceil(pixels * bits / 8);
    new Uint8Array(wasm.memory.buffer, wasm.lzw_input(), length).set(row.subarray(start * bits / 8, start * bits / 8 + length));
    const status = wasm.codec_png_pixels(length, depth, color, pixels, paletteLength, transparencyLength, !!rgba16);
    if (status) throw new Error(status === 3 ? "PNG invalid colormap index" : status === 2 ? "Truncated PNG image data" : "Unsupported PNG encoding");
    const bytes = new Uint8Array(wasm.memory.buffer, wasm.codec_decode_output(), pixels * 4);
    const wide = rgba16 ? new Uint16Array(wasm.memory.buffer, wasm.codec_decode_output() + 32768, pixels * 4) : undefined;
    if (stride === 1) {
      rgba.set(bytes, start * 4);
      if (wide) rgba16!.set(wide, start * 4);
    } else for (let pixel = 0; pixel < pixels; pixel++) {
      const target = (start + pixel) * stride * 4;
      rgba.set(bytes.subarray(pixel * 4, pixel * 4 + 4), target);
      if (wide) rgba16!.set(wide.subarray(pixel * 4, pixel * 4 + 4), target);
    }
  }
}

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
