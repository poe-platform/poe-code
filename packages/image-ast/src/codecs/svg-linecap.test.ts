import { expect, test } from "vitest";
import { decodeImage } from "./index.js";
import { SvgArtworkProbe } from "./svg-artwork.js";
import { decodeSvgSourceToStorage, decodeSvgToStorage } from "./svg-storage.js";
import type { ImageByteStorage } from "./png-storage.js";

// Recorded librsvg 2.58/Cairo geometry at 96 DPI. Ignore small edge-AA changes.
for (const cap of ["butt", "round", "square"]) {
  test(`ordinary SVG honors ${cap} caps and matches the styled shared-renderer control`, () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="192" height="64"><path d="M24 32 H152" fill="none" stroke="black" stroke-width="8" stroke-linecap="${cap}"/></svg>`;
    for (const text of [svg, svg.replace("<path", "<style>.unused {fill:black}</style><path")]) {
      const image = decodeImage(new TextEncoder().encode(text));
      const alpha = (x: number, y: number) => image.data[(y * image.width + x) * 4 + 3]!;
      expect([image.width, image.height]).toEqual([192, 64]);
      expect(alpha(21, 32)).toBe(cap === "butt" ? 0 : 255);
      expect(alpha(154, 32)).toBe(cap === "butt" ? 0 : 255);
      expect(alpha(20, 28)).toBe(cap === "square" ? 255 : 0);
      expect(alpha(155, 28)).toBe(cap === "square" ? 255 : 0);
      expect(alpha(80, 32)).toBe(255);
      expect(alpha(80, 36)).toBe(0);
      const bounds = [image.width, image.height, -1, -1];
      for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
        if (alpha(x, y) < 32) continue;
        bounds[0] = Math.min(bounds[0]!, x); bounds[1] = Math.min(bounds[1]!, y);
        bounds[2] = Math.max(bounds[2]!, x); bounds[3] = Math.max(bounds[3]!, y);
      }
      expect(bounds).toEqual(cap === "butt" ? [24, 28, 151, 35] : [20, 28, 155, 35]);
    }
  });
}

for (const mode of ["storage", "source"] as const) {
  test(`${mode} preserves square caps, source bytes, pixel limits and cancellation`, async () => {
    const text = '<svg width="48" height="32"><path d="M12 16 H36" fill="none" stroke="black" stroke-width="8" stroke-linecap="square"/></svg>';
    const bytes = new TextEncoder().encode(text), data = new Uint8Array(48 * 32 * 4);
    const storage: ImageByteStorage = {
      allocate() { return 0; },
      async read(position, length) { return data.slice(position, position + length); },
      async write(position, bytes) { data.set(bytes, position); }
    };
    const source = { size: bytes.length, async read(position: number, length: number) { return bytes.subarray(position, position + length); } };
    const decode = (signal: AbortSignal, limitInputPixels: number) => mode === "storage"
      ? decodeSvgToStorage(bytes, storage, signal, { limitInputPixels })
      : decodeSvgSourceToStorage(source, storage, signal, { limitInputPixels });
    await decode(new AbortController().signal, 48 * 32);
    expect([...data.slice((12 * 48 + 8) * 4, (12 * 48 + 8) * 4 + 4)]).toEqual([0, 0, 0, 255]);
    expect(new TextDecoder().decode(bytes)).toBe(text);
    await expect(decode(new AbortController().signal, 48 * 32 - 1)).rejects.toThrow("pixel limit");
    const reason = new Error("stop SVG caps");
    await expect(decode(AbortSignal.abort(reason), 48 * 32)).rejects.toBe(reason);
  });
}

test("detects a cap attribute split across source chunks", () => {
  const probe = new SvgArtworkProbe();
  expect(probe.write('<svg><path stroke-line')).toBe(false);
  expect(probe.write('cap="butt"/></svg>')).toBe(true);
});
