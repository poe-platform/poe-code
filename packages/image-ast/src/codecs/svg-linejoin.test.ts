import { expect, test } from "vitest";
import { decodeSvgImage } from "./svg-pdf.js";
import { decodeSvgSourceToStorage, decodeSvgToStorage } from "./svg-storage.js";
import type { ImageByteStorage } from "./png-storage.js";

const svg = (attributes: string, style = "") => `<svg xmlns="http://www.w3.org/2000/svg" width="192" height="64">${style}<path d="M32 48 L64 12 L96 48" fill="none" stroke="black" stroke-width="8" ${attributes}/></svg>`;

for (const mode of ["buffered", "storage", "source"] as const) {
  test(`${mode} preserves explicit SVG joins and the miter limit`, async () => {
    const render = async (attributes: string, style = "") => {
      let text = svg(attributes, style);
      if (mode === "source") {
        const start = text.indexOf(attributes);
        text = text.slice(0, start) + " ".repeat(4090 - start) + text.slice(start);
      }
      const bytes = new TextEncoder().encode(text);
      let data = new Uint8Array(0);
      const storage: ImageByteStorage = {
        allocate(length) {
          const position = data.length, grown = new Uint8Array(position + length);
          grown.set(data); data = grown; return position;
        },
        async read(position, length) { return data.slice(position, position + length); },
        async write(position, bytes) { data.set(bytes, position); }
      };
      const signal = new AbortController().signal;
      if (mode === "buffered") data = decodeSvgImage(bytes).data;
      else if (mode === "storage") await decodeSvgToStorage(bytes, storage, signal);
      else await decodeSvgSourceToStorage({ size: bytes.length, async read(position, length) {
        return bytes.subarray(position, position + length);
      } }, storage, signal);
      expect(new TextDecoder().decode(bytes)).toBe(text);
      return data.slice(0, 192 * 64 * 4);
    };
    const images: Uint8Array[] = [];
    for (const [attributes, top] of [
      ['stroke-linejoin="miter"', 6],
      ['stroke-linejoin="round"', 8],
      ['stroke-linejoin="bevel"', 9],
      ['stroke-linejoin="miter" stroke-miterlimit="1"', 9],
      ['stroke-miterlimit="1"', 9]
    ] as const) {
      const data = await render(attributes);
      images.push(data);
      // Recorded librsvg 2.58/Cairo geometry at 96 DPI; allow edge AA variance.
      const bounds = [192, 64, -1, -1];
      for (let y = 0; y < 64; y++) for (let x = 0; x < 192; x++) {
        if (data[(y * 192 + x) * 4 + 3]! <= 8) continue;
        bounds[0] = Math.min(bounds[0]!, x); bounds[1] = Math.min(bounds[1]!, y);
        bounds[2] = Math.max(bounds[2]!, x); bounds[3] = Math.max(bounds[3]!, y);
      }
      for (const [index, expected] of [29, top, 98, 50].entries()) expect(Math.abs(bounds[index]! - expected)).toBeLessThanOrEqual(1);
      const alpha = (x: number, y: number) => data[(y * 192 + x) * 4 + 3]!;
      expect(alpha(48, 30)).toBe(255);
      expect(alpha(64, 30)).toBe(0);
      if (top === 6) expect(alpha(63, 7)).toBeGreaterThanOrEqual(240);
      else expect(alpha(63, 7)).toBe(0);
      expect(data).toEqual(await render(attributes, '<style>.unused {fill:black}</style>'));
    }
    expect(images[0]).not.toEqual(images[1]);
    expect(images[1]).not.toEqual(images[2]);
    expect(images[3]).toEqual(images[2]);
    expect(images[4]).toEqual(images[2]);
  });
}
