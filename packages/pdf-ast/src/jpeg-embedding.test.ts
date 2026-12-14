import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { dictGet } from "./ast.js";
import { PdfDocument } from "./document.js";
import { PdfMemoryBudget } from "./memory-budget.js";
import reference from "./fixtures/jpeg-embedding/reference.json" with { type: "json" };

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const adobe = fixture("jpeg-embedding/adobe-cmyk.jpg");
const inversion = { kind: "array", items: [1, 0, 1, 0, 1, 0, 1, 0].map(value => ({ kind: "number", value })) };

it.each(["embedJpg", "embedJpeg"] as const)("%s preserves Adobe CMYK JPEG samples with the correct PDF polarity", method => {
  const doc = PdfDocument.create(), page = doc.addPage([48, 32]);
  page.drawRect({ x: 0, y: 0, width: 48, height: 32, fill: { r: 0.1, g: 0.3, b: 0.5 } });
  const image = doc[method](adobe);
  expect([image.width, image.height]).toEqual([8, 6]);
  page.drawImage(image, { x: 8, y: 4, width: 32, height: 24 });
  const saved = PdfDocument.load(doc.save());
  const stream = saved.cos.resolve(image.xobjectRef);
  expect(stream?.kind).toBe("stream");
  if (stream?.kind !== "stream") throw new Error("Missing embedded JPEG");
  expect(stream.rawBytes).toEqual(adobe);
  expect(dictGet(stream.dict, "ColorSpace")).toMatchObject({ kind: "name", decoded: "DeviceCMYK" });
  expect(dictGet(stream.dict, "Filter")).toMatchObject({ kind: "name", decoded: "DCTDecode" });
  expect(dictGet(stream.dict, "Decode")).toMatchObject(inversion);
});

it.each(reference.cases)("preserves $file samples, dimensions, and placement", ({ file, dimensions, samples }) => {
  const bytes = fixture(file), doc = PdfDocument.create();
  const image = doc.embedJpg(bytes), page = doc.addPage([48, 32]);
  expect([image.width, image.height]).toEqual(dimensions);
  page.drawRect({ x: 0, y: 0, width: 48, height: 32, fill: { r: 0.1, g: 0.3, b: 0.5 } });
  page.drawImage(image, { x: 8, y: 4, width: 32, height: 24 });
  const saved = PdfDocument.load(doc.save()), stream = saved.cos.resolve(image.xobjectRef);
  if (stream?.kind !== "stream") throw new Error("Missing embedded JPEG");
  expect(stream.rawBytes).toEqual(bytes);
  const colorSpace = file.includes("cmyk") ? "DeviceCMYK" : file.includes("jpeg-L-") ? "DeviceGray" : "DeviceRGB";
  expect(dictGet(stream.dict, "ColorSpace")).toMatchObject({ kind: "name", decoded: colorSpace });
  if (file.includes("adobe-cmyk")) expect(dictGet(stream.dict, "Decode")).toMatchObject(inversion);
  else expect(dictGet(stream.dict, "Decode")).toBeUndefined();
  const bitmap = saved.getPage(0).renderToBitmap({ scale: 1 });
  expect([bitmap.width, bitmap.height]).toEqual([48, 32]);
  for (const [i, x] of [0, 12, 20, 28, 36, 44].entries()) {
    for (let c = 0; c < 3; c++) {
      expect(Math.abs(bitmap.data[(16 * 48 + x) * 4 + c]! - samples[i]![c]!)).toBeLessThanOrEqual(10);
    }
  }
});

it("recognizes Adobe APP14 after the frame header and ignores unrelated or truncated APP14 data", () => {
  // The fixture starts with a 16-byte APP14 segment. Move it immediately before SOS.
  const app14 = adobe.subarray(2, 18), without = adobe.slice(18);
  const sos = without.findIndex((byte, i) => byte === 0xff && without[i + 1] === 0xda);
  const reordered = new Uint8Array([0xff, 0xd8, ...without.subarray(0, sos), ...app14, ...without.subarray(sos)]);
  const unrelated = adobe.slice(); unrelated[6] = 0x42;
  const truncated = new Uint8Array([0xff, 0xd8, 0xff, 0xee, 0, 7, ...adobe.subarray(6, 11), ...without]);
  for (const bytes of [reordered, unrelated, truncated]) {
    const doc = PdfDocument.create();
    const image = doc.embedJpg(bytes), stream = doc.cos.resolve(image.xobjectRef);
    expect([image.width, image.height]).toEqual([8, 6]);
    if (stream?.kind !== "stream") throw new Error("Missing embedded JPEG");
    if (bytes === reordered) expect(dictGet(stream.dict, "Decode")).toMatchObject(inversion);
    else expect(dictGet(stream.dict, "Decode")).toBeUndefined();
  }
});

it("keeps JPEG embedding under the caller's memory budget and releases reservations", () => {
  const host = new PdfMemoryBudget(2 * 1024 * 1024), memoryBudget = new PdfMemoryBudget(1024 * 1024, host);
  const doc = PdfDocument.create({ memoryBudget });
  doc.embedJpg(adobe);
  const used = memoryBudget.liveBytes;
  const release = memoryBudget.reserve(memoryBudget.maxMemoryBytes - used);
  expect(() => { for (let i = 0; i < 8; i++) doc.embedJpg(adobe); }).toThrow("PDF working-memory");
  release();
  doc.embedJpeg(adobe);
  expect(host.liveBytes).toBeGreaterThan(0);
  memoryBudget.close();
  expect(host.liveBytes).toBe(0);
});
