import { expect, it } from "vitest";
import { readXpmImage } from "./xpm.js";
import type { RgbaImage } from "../ast.js";
import { encodeXpmImage, encodeXpmFromStorage } from "./xpm-output.js";

it.each([false, true])("uses recorded native grayscale names only after byte quantization (%s)", quantized => {
  // ImageMagick 7.1.2-35 Q16-HDRI: Gray retains fractional samples even
  // when its XPM hex bytes match gray7/gray21; -depth 8 enables those names.
  const grays = [18.40743, 54.22728, 59.50496, 182.36529, 255];
  const data = Uint8Array.from(grays.flatMap(gray => [Math.round(gray), Math.round(gray), Math.round(gray), 255]));
  const image: RgbaImage = { width: 5, height: 1, data,
    evaluateSamples: Float64Array.from(quantized ? data : grays.flatMap(gray => [gray, gray, gray, 255])),
    format: "raw", space: "b-w", channels: 1, depth: "uchar", density: 72, hasAlpha: false };
  const output = encodeXpmImage(image);
  expect(new TextDecoder().decode(output)).toBe(`/* XPM */
static char *image[] = {
/* columns rows colors chars-per-pixel */
"5 1 5 1 ",
"  c ${quantized ? "gray7" : "#121212"}",
". c ${quantized ? "gray21" : "#363636"}",
"X c #3C3C3C",
"o c #B6B6B6",
"O c white",
/* pixels */
" .XoO"
};
`);
  expect(readXpmImage(output).data).toEqual(data);
});

it("uses multi-character keys across bounded pixel chunks", async () => {
  const image: RgbaImage = { width: 1100, height: 2, data: Uint8Array.from(Array.from({ length: 2200 }, (_, i) => [i % 256, Math.floor(i / 256), 12, 255]).flat()), format: "raw", space: "srgb", channels: 4, depth: "uchar", hasAlpha: false, density: 72 };
  const expected = encodeXpmImage(image), chunks: Uint8Array[] = [];
  for await (const chunk of encodeXpmFromStorage({ ...image, position: 0 }, {
    allocate() { throw new Error("Unexpected allocation"); },
    async read(position, length) { expect(length).toBeLessThanOrEqual(4096); return image.data.slice(position, position + length); },
    async write() { throw new Error("Unexpected write"); },
  }, new AbortController().signal)) chunks.push(chunk);
  expect(Buffer.concat(chunks)).toEqual(Buffer.from(expected));
  const strings = new TextDecoder().decode(expected).split("\n").filter(line => line.startsWith('"')).map(line => line.slice(1, line.lastIndexOf('"')));
  expect(strings[0]).toBe("1100 2 2200 2 ");
  const palette = new Map(strings.slice(1, 2201).map(line => [line.slice(0, 2), line.slice(5)]));
  expect(palette.size).toBe(2200);
  for (let y = 0; y < 2; y++) {
    const row = strings[2201 + y]!;
    expect(row.length).toBe(2200);
    for (let x = 0; x < 1100; x++) {
      const i = y * 1100 + x;
      expect(palette.get(row.slice(x * 2, x * 2 + 2))).toBe(`#${(i % 256).toString(16).padStart(2, "0")}${Math.floor(i / 256).toString(16).padStart(2, "0")}0c`.toUpperCase());
    }
  }
});

it.each([63, 64, 65, 70, 90, 92, 93, 100])("preserves pixels with native XPM symbol widths for %i colors", colors => {
  const image: RgbaImage = { width: colors, height: 1,
    data: Uint8Array.from(Array.from({ length: colors }, (_, i) => [3 * i % 256, i, 255 - i, 255]).flat()),
    format: "raw", space: "srgb", channels: 4, depth: "uchar", hasAlpha: false, density: 72 };
  const bytes = encodeXpmImage(image);
  expect(new TextDecoder().decode(bytes).split("\n")[3]).toBe(`"${colors} 1 ${colors} ${colors <= 92 ? 1 : 2} ",`);
  expect(readXpmImage(bytes).data).toEqual(image.data);
});

for (const plane of ["evaluateSamples", "data16", "dataFloat"] as const)
for (const indexed of [false, true])
it(`keeps fractional palette spelling across bounded borrowed storage (${plane}, indexed=${indexed})`, async () => {
  const width = 1100;
  const data = Uint8Array.from(Array.from({ length: width }, (_, i) => [i === width - 1 ? 18 : 54, i === width - 1 ? 18 : 54, i === width - 1 ? 18 : 54, 255]).flat());
  const working = Float64Array.from(data);
  // Only the last pixel is fractional: exercise the entire sample scan.
  working.fill(18.4, working.length - 4, working.length - 1);
  const samples = plane === "evaluateSamples" ? working : plane === "data16"
    ? Uint16Array.from(working, value => Math.round(value * 257)) : Float32Array.from(working, value => value / 255);
  const indices = Uint8Array.from({ length: width }, (_, i) => i === width - 1 ? 1 : 0);
  const image: RgbaImage = { width, height: 1, data, [plane]: samples,
    ...(indexed ? { isPalette: true, indexedColors: [0xff363636, 0xff121212], pngIndices: indices } : {}),
    format: "raw", space: "b-w", channels: 1, depth: "uchar", density: 72, hasAlpha: false };
  const backing = Buffer.concat([data, indices, new Uint8Array(samples.buffer)]);
  const samplePosition = data.length + indices.length;
  const stored = { ...image, position: 0,
    ...(indexed ? { storedPngIndices: { position: data.length, width, height: 1 } } : {}),
    ...(plane === "evaluateSamples" ? { storedEvaluateSamples: samplePosition }
      : plane === "data16" ? { storedData16: { position: samplePosition, length: samples.length } }
        : { storedDataFloat: { position: samplePosition, length: samples.length } }) };
  const borrowed = new Uint8Array(4096), chunks: Uint8Array[] = [];
  for await (const chunk of encodeXpmFromStorage(stored, {
    allocate() { throw new Error("Unexpected allocation"); },
    async write() { throw new Error("Unexpected write"); },
    async read(position, length) {
      expect(length).toBeLessThanOrEqual(4096);
      borrowed.fill(0);
      borrowed.set(backing.subarray(position, position + length));
      return borrowed.subarray(0, length);
    }
  }, new AbortController().signal)) chunks.push(chunk);
  const output = encodeXpmImage(image);
  expect(Buffer.concat(chunks)).toEqual(Buffer.from(output));
  const text = new TextDecoder().decode(output);
  expect(text).toContain(' c gray21",');
  expect(text).toContain(' c #121212",');
  expect(readXpmImage(output).data).toEqual(data);
});
