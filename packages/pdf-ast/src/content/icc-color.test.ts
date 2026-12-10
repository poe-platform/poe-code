import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { cosArray, cosDict, cosName, cosNumber, cosStream, dictGet, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfError } from "../errors.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { convertRetainedContentColor, resolveRetainedMaskParameters } from "../extract/retained-color.js";
import { createIccColorTransform } from "./icc-color.js";

const fixture = PdfDocument.load(readFileSync(new URL("../fixtures/pdfjs-transparency_group.pdf", import.meta.url)));
const stream = [...fixture.cos.objects.values()].map(object => object.value).find(node => node.kind === "stream" && dictGet(node.dict, "N"));
if (stream?.kind !== "stream") throw new Error("Missing ICC fixture");
const profile = fixture.cos.decodeStream(stream);

it.each([
  [[.8, .6, .2], [221, 154, 34]], [[.7, .3, .2], [205, 75, 46]],
  [[0, 0, 0], [0, 0, 0]], [[1, 1, 1], [255, 255, 255]],
  [[1, 0, 0], [255, 0, 0]], [[0, .5, 1], [0, 129, 255]],
])("matches LittleCMS Adobe RGB to sRGB: %j", (input, expected) => {
  // liblcms2, relative colorimetric, double RGB input and 8-bit sRGB output.
  const actual = createIccColorTransform(profile)!(input).map(value => Math.round(value * 255));
  expected.forEach((value, index) => expect(Math.abs(actual[index]! - value)).toBeLessThanOrEqual(1));
});

it.each([0, 12, 128, 131, 559])("falls back for a truncated %i-byte profile", length => {
  expect(createIccColorTransform(profile.slice(0, length))).toBeUndefined();
});
it.each([
  [36, 0], [128, 0xffffffff], [136, 0xffffffff], [140, 0xffffffff],
  [452, 0], [460, 0xffffffff], [132, 0x41324230],
])("falls back for invalid or unsupported profile field %i", (at, value) => {
  const bytes = new Uint8Array(profile); new DataView(bytes.buffer).setUint32(at, value);
  expect(createIccColorTransform(bytes)).toBeUndefined();
});

it.each([false, true, "filter"])("converts vector colors and preserves invalid-profile Alternate (invalid=%s)", async invalid => {
  const doc = PdfDocument.create(), page = doc.addPage([2, 2]);
  const icc = doc.cos.allocateObject(cosStream(cosDict({ N: cosNumber(3), Alternate: cosName("DeviceRGB"), ...(invalid === "filter" ? { Filter: cosName("Unsupported") } : {}) }), invalid ? new Uint8Array([1]) : profile));
  const resources = cosDict({ ColorSpace: cosDict({ Profile: cosArray([cosName("ICCBased"), icc]) }) });
  dictSet(page.pageDict, "Resources", resources);
  page.setRawContentStream(new TextEncoder().encode("/Profile cs .8 .6 .2 scn 0 0 2 2 re f"));
  const expected = invalid ? [204, 153, 51] : [221, 154, 34];
  const pixel = page.renderToBitmap({ scale: 1 }).data.slice(0, 3);
  expected.forEach((value, index) => expect(Math.abs(pixel[index]! - value)).toBeLessThanOrEqual(1));
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", doc.save());
  const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
  const retained = await PdfRetainedDocument.open(source, storage);
  try {
    const color = await convertRetainedContentColor(retained, undefined, "Profile", [.8, .6, .2], resources, storage);
    expected.forEach((value, index) => expect(Math.abs(Math.round(color[index]! * 255) - value)).toBeLessThanOrEqual(1));
    const mask = cosDict({ BC: cosArray([.8, .6, .2].map(value => cosNumber(value))) });
    const form = cosStream(cosDict({ Group: cosDict({ S: cosName("Transparency"), CS: cosArray([cosName("ICCBased"), icc]) }) }), new Uint8Array());
    const parameters = await resolveRetainedMaskParameters(retained, mask, form, resources, storage);
    const backdrop = parameters.backdrop!;
    [backdrop.r, backdrop.g, backdrop.b].forEach((value, index) => expect(Math.abs(Math.round(value * 255) - expected[index]!)).toBeLessThanOrEqual(1));
    await expect(convertRetainedContentColor(retained, undefined, "Profile", [.8, .6, .2], resources, storage, { maxWorkingBytes: 1 })).rejects.toThrow("limit");
    for (const reason of [new PdfError("E_LIMIT", "profile byte limit"), { cancelled: true }]) {
      const decode = vi.spyOn(retained.objects, "decodeStream").mockImplementation(async function* () { yield new Uint8Array([0]); throw reason; });
      try { await expect(convertRetainedContentColor(retained, undefined, "Profile", [.8, .6, .2], resources, storage)).rejects.toBe(reason); }
      finally { decode.mockRestore(); }
    }
  } finally { await retained.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

it("converts directly into an RGB output profile without clipping through sRGB", () => {
  const transform = createIccColorTransform(profile, profile)!;
  for (const input of [[.8, .6, .2], [1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, 0], [1, 1, 1]]) {
    transform(input).forEach((value, index) => expect(value).toBeCloseTo(input[index]!, 6));
  }
  expect(createIccColorTransform(profile, new Uint8Array([1]))!([.8, .6, .2]))
    .toEqual(createIccColorTransform(profile)!([.8, .6, .2]));
});

it("propagates output-profile limits and cancellation through retained color reads", async () => {
  const input = readFileSync(new URL("../fixtures/verapdf-output-intent-explicit-icc.pdf", import.meta.url));
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", input);
  const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input");
  const retained = await PdfRetainedDocument.open(source, storage);
  try {
    const doc = PdfDocument.load(input);
    const resources = doc.cos.resolveDict(dictGet(doc.getPage(0).pageDict, "Resources"));
    const original = retained.objects.decodeStream.bind(retained.objects);
    for (const reason of [new PdfError("E_LIMIT", "output profile byte limit"), { cancelled: true }]) {
      const decode = vi.spyOn(retained.objects, "decodeStream").mockImplementation(async function* (...args) {
        for await (const bytes of original(...args)) {
          // The Apple source is 552 bytes; the Adobe output profile is 560.
          if (bytes.length === 560) throw reason;
          yield bytes;
        }
      });
      try { await expect(convertRetainedContentColor(retained, undefined, "ProfileRGB", [.2, .6, .8], resources, storage)).rejects.toBe(reason); }
      finally { decode.mockRestore(); }
    }
  } finally { await retained.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
