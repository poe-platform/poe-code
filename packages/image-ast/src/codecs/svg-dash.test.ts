import { expect, test } from "vitest";
import { decodeSvgImage } from "./svg-pdf.js";
import { SvgArtworkProbe } from "./svg-artwork.js";
import { decodeSvgSourceToStorage, decodeSvgToStorage } from "./svg-storage.js";
import type { ImageByteStorage } from "./png-storage.js";
import cases from "./svg-dash-cases.json";

// Recorded librsvg 2.58/Cairo render_document output at 96 DPI. Sample inside
// the stroke, away from its top/bottom antialiasing edges; # is opaque black.
for (const fixture of cases.filter(fixture => fixture.name !== "dash-segments")) {
  test(`renders ordinary SVG ${fixture.name} like the shared renderer and native geometry`, () => {
    const bytes = new TextEncoder().encode(fixture.svg);
    const image = decodeSvgImage(bytes);
    expect(image).toMatchObject({ width: 192, height: 64 });
    for (const y of [29, 32, 34]) {
      const alpha = Array.from({ length: 192 }, (_, x) => image.data[(y * 192 + x) * 4 + 3]);
      expect(alpha).toEqual([...fixture.alphaRow].map(value => value === "#" ? 255 : 0));
    }
    const styled = fixture.svg.replace("<path", '<style>.unused {fill:black}</style><path');
    expect(image.data).toEqual(decodeSvgImage(new TextEncoder().encode(styled)).data);
    expect(new TextDecoder().decode(bytes)).toBe(fixture.svg);
  });
}

test("odd dash lists repeat and dashes match independently authored shared-renderer subpaths", () => {
  const render = (name: string) => decodeSvgImage(new TextEncoder().encode(cases.find(fixture => fixture.name === name)!.svg)).data;
  expect(render("dash-odd")).toEqual(render("dash-even"));
  const segments = cases.find(fixture => fixture.name === "dash-segments")!.svg.replace("<path", '<style>.unused {fill:black}</style><path');
  expect(render("dash-offset0")).toEqual(decodeSvgImage(new TextEncoder().encode(segments)).data);
});

for (const sourceBacked of [false, true]) {
  test(`retains dashed SVG geometry with ${sourceBacked ? "source" : "buffered"} storage`, async () => {
    const fixture = cases[0]!;
    const bytes = new TextEncoder().encode(fixture.svg);
    let surface = new Uint8Array(0);
    const storage: ImageByteStorage = {
      allocate(length) {
        const position = surface.length, next = new Uint8Array(position + length);
        next.set(surface); surface = next; return position;
      },
      async read(position, length) { return surface.slice(position, position + length); },
      async write(position, chunk) { surface.set(chunk, position); }
    };
    const source = { size: bytes.length, async read(position: number, length: number) { return bytes.subarray(position, position + length); } };
    const signal = new AbortController().signal;
    if (sourceBacked) await decodeSvgSourceToStorage(source, storage, signal);
    else await decodeSvgToStorage(bytes, storage, signal);
    expect(surface.subarray(0, 192 * 64 * 4)).toEqual(decodeSvgImage(bytes).data);
    expect(surface[(32 * 192 + 34) * 4 + 3]).toBe(0);
    const allocated = surface;
    if (sourceBacked) await expect(decodeSvgSourceToStorage(source, storage, signal, { limitInputPixels: 100 })).rejects.toThrow("pixel limit");
    else await expect(decodeSvgToStorage(bytes, storage, signal, { limitInputPixels: 100 })).rejects.toThrow("pixel limit");
    expect(surface).toBe(allocated);
  });
}

for (const attribute of ["stroke-dasharray", "stroke-dashoffset"]) {
  test(`recognizes ${attribute} split across source chunks`, () => {
    const probe = new SvgArtworkProbe();
    expect(probe.write(`<svg><path ${attribute.slice(0, 10)}`)).toBe(false);
    expect(probe.write(`${attribute.slice(10)}="8"/></svg>`)).toBe(true);
  });
}
