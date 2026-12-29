import { expect, test } from "vitest";
import { SvgArtworkProbe } from "./svg-artwork.js";
import { decodeSvgImage } from "./svg-pdf.js";
import { decodeSvgSourceToStorage, decodeSvgToStorage } from "./svg-storage.js";
import type { ImageByteStorage } from "./png-storage.js";

const svg = (anchor: string, adjust = "spacingAndGlyphs") => `<svg width="192" height="64"><text x="96" y="40" font-family="Times" font-size="24" text-anchor="${anchor}" textLength="48" lengthAdjust="${adjust}" fill="red">iiiiiiiiiiii</text></svg>`;

for (const anchor of ["start", "middle", "end"]) {
  test(`constrained text retains its width and ${anchor} anchor`, () => {
    const text = svg(anchor), bytes = new TextEncoder().encode(text);
    const image = decodeSvgImage(bytes);
    const left = 96 - (anchor === "middle" ? 24 : anchor === "end" ? 48 : 0);
    const columns = [];
    for (let x = 0; x < image.width; x++) {
      if (Array.from({ length: image.height }, (_, y) => image.data[(y * image.width + x) * 4 + 3]!).some(alpha => alpha > 32)) columns.push(x);
    }
    expect(columns.length).toBeGreaterThan(0);
    expect(columns[0]).toBeGreaterThanOrEqual(left - 1);
    expect(columns.at(-1)).toBeLessThanOrEqual(left + 48);
    expect(columns.at(-1)! - columns[0]!).toBeGreaterThan(40);
    expect(bytes).toEqual(new TextEncoder().encode(text));
  });
}

for (const adjust of ["spacing", "spacingAndGlyphs"]) {
  for (const mode of ["buffered", "storage", "source"]) {
    test(`${mode} honors ${adjust}, pixel limits, ownership and cancellation`, async () => {
      const text = svg("middle", adjust), bytes = new TextEncoder().encode(text);
      const expected = decodeSvgImage(new TextEncoder().encode(text.replace("<text", "<defs/><text"))).data;
      let data = new Uint8Array(0);
      const storage: ImageByteStorage = {
        allocate(length) { data = new Uint8Array(length); return 0; },
        async read(position, length) { return data.slice(position, position + length); },
        async write(position, chunk) { data.set(chunk, position); }
      };
      const source = { size: bytes.length, async read(position: number, length: number) { return bytes.subarray(position, position + length); } };
      const decode = (signal: AbortSignal, limitInputPixels: number, checkBudget = () => {}) => mode === "source"
        ? decodeSvgSourceToStorage(source, storage, signal, { limitInputPixels, checkBudget })
        : decodeSvgToStorage(bytes, storage, signal, { limitInputPixels, checkBudget });
      if (mode === "buffered") {
        expect(decodeSvgImage(bytes).data).toEqual(expected);
        const reason = new Error("owner stopped constrained text");
        let calls = 0;
        expect(() => decodeSvgImage(bytes, { checkBudget() { if (++calls === 4) throw reason; } })).toThrow(reason);
      } else {
        await decode(new AbortController().signal, 192 * 64);
        expect(data).toEqual(expected);
        const allocated = data;
        await expect(decode(new AbortController().signal, 192 * 64 - 1)).rejects.toThrow("pixel limit");
        expect(data).toBe(allocated);
        const reason = new Error("owner stopped constrained text");
        await expect(decode(AbortSignal.abort(reason), 192 * 64)).rejects.toBe(reason);
        let calls = 0;
        await expect(decode(new AbortController().signal, 192 * 64, () => { if (++calls === 4) throw reason; })).rejects.toBe(reason);
      }
      expect(bytes).toEqual(new TextEncoder().encode(text));
    });
  }
}

for (const attribute of ["textLength", "lengthAdjust"]) {
  test(`recognizes ${attribute} across source chunks`, () => {
    const probe = new SvgArtworkProbe();
    expect(probe.write(`<svg><text ${attribute.slice(0, 4)}`)).toBe(false);
    expect(probe.write(`${attribute.slice(4)}="48">i</text></svg>`)).toBe(true);
  });
}

for (const dimensions of ['width=".01pt" height=".01pt"', 'width=".01" height="64"']) {
  test(`constrained text preserves the minimum raster size for ${dimensions}`, async () => {
    const bytes = new TextEncoder().encode(svg("middle").replace('width="192" height="64"', `${dimensions} viewBox="0 0 192 64"`));
    const expected = decodeSvgImage(bytes);
    expect(expected.width).toBe(1);
    let data = new Uint8Array(0);
    const storage: ImageByteStorage = {
      allocate(length) { data = new Uint8Array(length); return 0; },
      async read(position, length) { return data.slice(position, position + length); },
      async write(position, chunk) { data.set(chunk, position); }
    };
    await decodeSvgToStorage(bytes, storage, new AbortController().signal);
    expect(data).toEqual(expected.data);
    await decodeSvgSourceToStorage({ size: bytes.length, async read(position, length) { return bytes.subarray(position, position + length); } }, storage, new AbortController().signal);
    expect(data).toEqual(expected.data);
  });
}
