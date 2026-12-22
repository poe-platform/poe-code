import { expect, test } from "vitest";
import { decodeImage } from "./index.js";
import { decodeSvgSourceToStorage, decodeSvgToStorage } from "./svg-storage.js";
import type { ImageByteStorage } from "./png-storage.js";

const source = '<svg xmlns="http://www.w3.org/2000/svg" width="192" height="64"><g font-family="DejaVu Sans" font-weight="bold" font-size="18"><text x="12" y="24">North<tspan x="12" dy="24">South Ω</tspan></text></g></svg>';

for (const mode of ["buffered", "storage", "source"] as const) {
  test(`${mode} preserves positioned SVG spans and inherited text style`, async () => {
    // Put the span opening tag across the source reader's 4 KiB boundary.
    const text = mode === "source" ? `<!--${" ".repeat(4093 - source.indexOf("<tspan") - 7)}-->${source}` : source;
    const bytes = new TextEncoder().encode(text);
    let data = new Uint8Array(0);
    const storage: ImageByteStorage = {
      allocate(length) {
        const position = data.length, previous = data;
        data = new Uint8Array(position + length);
        data.set(previous);
        return position;
      },
      async read(position, length) { return data.slice(position, position + length); },
      async write(position, bytes) { data.set(bytes, position); }
    };
    const signal = new AbortController().signal;
    const image = mode === "buffered" ? decodeImage(bytes) : mode === "storage"
      ? await decodeSvgToStorage(bytes, storage, signal)
      : await decodeSvgSourceToStorage({ size: bytes.length, async read(position, length) {
        return bytes.subarray(position, position + length);
      } }, storage, signal);
    const pixels = "data" in image ? image.data : data.subarray(image.position, image.position + 192 * 64 * 4);
    const bounds = [192, 64, -1, -1];
    for (let y = 0; y < 64; y++) for (let x = 0; x < 192; x++) {
      if (pixels[(y * 192 + x) * 4 + 3]! < 32) continue;
      bounds[0] = Math.min(bounds[0]!, x); bounds[1] = Math.min(bounds[1]!, y);
      bounds[2] = Math.max(bounds[2]!, x); bounds[3] = Math.max(bounds[3]!, y);
    }
    // Recorded librsvg/Cairo result using the bundled DejaVu Sans Bold font.
    expect(bounds).toEqual([13, 10, 92, 48]);
    expect(new TextDecoder().decode(bytes)).toBe(text);
  });
}

test("nested spans retain inherited fill, weight and positioning", () => {
  const nested = source.replace('font-size="18"', 'font-size="18" fill="blue"')
    .replace('South Ω', 'South <tspan>Ω</tspan>');
  const image = decodeImage(new TextEncoder().encode(nested));
  const reference = decodeImage(new TextEncoder().encode(source.replace('font-size="18"', 'font-size="18" fill="blue"')));
  expect(image.data).toEqual(reference.data);
  expect(image.data.some((value, index) => index % 4 === 2 && value === 255)).toBe(true);
});
