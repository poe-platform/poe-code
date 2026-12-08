import {byteCodecRuntime} from "./runtime.js";

/** Reconstruct complete PDF TIFF-predictor rows, including packed and big-endian samples. */
export function unfilterTiffRows(bytes: Uint8Array, colors: number, depth: number, columns: number): void {
  if (!ArrayBuffer.isView(bytes) || Object.prototype.toString.call(bytes) !== "[object Uint8Array]") throw new TypeError("Expected Uint8Array");
  const samples = columns * colors, rowBytes = Math.ceil(samples * depth / 8);
  if (![1, 2, 4, 8, 16].includes(depth) || !Number.isSafeInteger(colors) || colors < 1
    || !Number.isSafeInteger(colors * depth) || !Number.isSafeInteger(columns) || columns < 1 || !Number.isSafeInteger(samples)
    || !Number.isSafeInteger(samples * depth) || bytes.length % rowBytes !== 0) throw new RangeError("Invalid TIFF predictor layout");
  const wasm = byteCodecRuntime(), stride = Math.ceil(colors * depth / 8), padding = stride * 8 - colors * depth;
  const batch = rowBytes <= 32760 ? Math.floor(65536 / rowBytes) * rowBytes : rowBytes;
  for (let at = 0; at < bytes.length; at += batch) {
    const row = bytes.subarray(at, at + batch);
    if (rowBytes <= 32760) {
      new Uint8Array(wasm.memory.buffer, wasm.lzw_input(), row.length).set(row);
      wasm.codec_tiff_unfilter(row.length, depth, colors * depth, 0, samples);
      row.set(new Uint8Array(wasm.memory.buffer, wasm.lzw_input(), row.length));
      continue;
    }
    for (let offset = 0; offset < row.length; offset += 32760) {
      const length = Math.min(32760, row.length - offset);
      // Packed left samples can span one extra byte. The prefix holds only the
      // decoded window this chunk needs, even when the pixel stride is much wider.
      const prefix = Math.min(stride, length + (depth < 8 ? 1 : 0));
      const buffer = new Uint8Array(wasm.memory.buffer, wasm.lzw_input(), prefix + length);
      buffer.fill(0, 0, prefix);
      const start = Math.max(0, offset - stride), end = Math.max(0, offset - stride + prefix);
      if (end > start) buffer.set(row.subarray(start, end), Math.max(0, stride - offset));
      buffer.set(row.subarray(offset, offset + length), prefix);
      wasm.codec_tiff_unfilter(length, depth, prefix * 8 - padding, prefix, Math.min(length * 8 / depth, samples - offset * 8 / depth));
      row.set(new Uint8Array(wasm.memory.buffer, wasm.lzw_input() + prefix, length), offset);
    }
  }
}
