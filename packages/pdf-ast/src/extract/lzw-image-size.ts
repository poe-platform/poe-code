import type { PdfFilterDecodeParms } from "../cos/filters.js";

/** Poppler counts bytes read to fill the image rows, without reading the LZW end code.
 * Track phrase lengths instead of expanding pixels; the dictionary stays at 4096 entries.
 * Call next(undefined) at EOF to retain the consumed size of a truncated stream. */
export function* lzwImageSize(sampleBytes: number, parms: PdfFilterDecodeParms = {}): Generator<void, number, number | undefined> {
  const predictor = parms.Predictor ?? 1;
  if (predictor > 1) {
    const rowBytes = Math.ceil((parms.Columns ?? 1) * (parms.Colors ?? 1) * (parms.BitsPerComponent ?? 8) / 8);
    if (rowBytes > 0) sampleBytes = Math.ceil(sampleBytes / rowBytes) * (rowBytes + (predictor >= 10 ? 1 : 0));
  }
  const lengths = new Uint16Array(4096);
  let width = 9, next = 258, previous = 0, buffer = 0, bits = 0, consumed = 0;
  while (sampleBytes > 0) {
    while (bits < width) {
      const byte = yield;
      if (byte === undefined) return consumed;
      buffer = (buffer << 8) | byte;
      bits += 8;
      consumed++;
    }
    bits -= width;
    const code = (buffer >>> bits) & ((1 << width) - 1);
    if (code === 257) break;
    if (code === 256) { width = 9; next = 258; previous = 0; continue; }
    if (code > next || code === next && !previous) break;
    const length = code < 256 ? 1 : code === next ? previous + 1 : lengths[code]!;
    sampleBytes -= length;
    if (previous && next < 4096) {
      lengths[next++] = previous + 1;
      if (width < 12 && next + (parms.EarlyChange ?? 1) === 1 << width) width++;
    }
    previous = length;
  }
  return consumed;
}
