import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { admitImage } from "./image-admission.js";
import { Image } from "./image-value.js";
import { addImage } from "./image-insertion.js";
import { replaceImage } from "./image-replacement.js";
import { createPresentation } from "./creation.js";
import { readImages } from "./images.js";
import { resourceContext } from "./resource-limits.js";
import { inspectZip } from "../tests/zip-reader.js";

beforeAll(() => {
  const timer = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((callback: () => void, delay?: number) =>
    delay === 0 ? setImmediate(callback) : timer(callback, delay)) as typeof setTimeout);
});
afterAll(() => vi.restoreAllMocks());

// MS-EMF: ENHMETAHEADER followed by EMR_EOF, with no drawing records.
function emf(): Uint8Array {
  const bytes = new Uint8Array(108), view = new DataView(bytes.buffer);
  for (const [offset, value] of [[0, 1], [4, 88], [16, 42], [20, 24],
    [32, 4200], [36, 2400], [40, 0x464d4520], [44, 0x10000], [48, 108],
    [52, 2], [56, 1], [72, 1920], [76, 1080], [80, 508], [84, 286],
    [88, 14], [92, 20], [104, 20]]) view.setUint32(offset!, value!, true);
  return bytes;
}
const svg = new TextEncoder().encode('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="42" height="24"><rect width="42" height="24" fill="red"/></svg>');
const jpeg = Uint8Array.from([255, 216, 255, 217]);
const vectors = [["image/svg+xml", "svg", svg], ["image/emf", "emf", emf()], ["image/x-emf", "emf", emf()]] as const;

it.each(vectors)("admits %s as unchanged image bytes", (type, extension, bytes) => {
  expect(admitImage(bytes, type).extension).toBe(extension);
  const value = new Image(bytes);
  expect(value.ext).toBe(extension);
  expect(value.blob).toEqual(bytes);
  const padded = new Uint8Array(bytes.length + 7);
  padded.set(bytes, 7);
  expect(admitImage(padded.subarray(7), type).extension).toBe(extension);
});

it.each(vectors)("inserts and replaces %s through the public editing APIs", async (contentType, extension, bytes) => {
  const context = resourceContext();
  const input = await createPresentation({ slides: [{}] }, context);
  const output = await addImage(input, { slide: 1, bytes, contentType, width: 42000, height: 24000 }, context);
  const parts = inspectZip(output);
  expect(parts.find(part => part.name === `ppt/media/image1.${extension}`)?.payload).toEqual(bytes);
  expect((await readImages(output, {}, context)).media[0]?.contentType).toBe(contentType);
  const replaced = await replaceImage(output, { slide: 1, image: 1 }, jpeg, { contentType: "image/jpeg" }, context);
  expect(replaced.affected).toBe(1);
  expect((await readImages(replaced.bytes, {}, context)).media[0]?.contentType).toBe("image/jpeg");
  const restored = await replaceImage(replaced.bytes, { slide: 1, image: 1 }, bytes, { contentType }, context);
  expect(restored.affected).toBe(1);
  expect(inspectZip(restored.bytes).find(part => part.name.endsWith(`.${extension}`))?.payload).toEqual(bytes);
});

it.each([
  '<html xmlns="http://www.w3.org/1999/xhtml"/>',
  '<svg xmlns="http://www.w3.org/2000/svg"><g></svg>',
  '<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///private">]><svg xmlns="http://www.w3.org/2000/svg">&x;</svg>'
])("rejects malformed SVG and entity declarations", text => {
  expect(() => admitImage(new TextEncoder().encode(text), "image/svg+xml"))
    .toThrowError(expect.objectContaining({ code: "invalid-value" }));
});
it.each([0, 4, 40, 44, 48, 52, 88, 92, 104])("rejects corrupt EMF field at %i", offset => {
  const bytes = emf();
  new DataView(bytes.buffer).setUint32(offset, 0, true);
  expect(() => admitImage(bytes, "image/emf")).toThrowError(expect.objectContaining({ code: "invalid-value" }));
});

it("admits an encoded bitmap above 32 MiB while honoring configured insertion limits", async () => {
  const width = 4096, height = 2731;
  const bytes = new Uint8Array(54 + width * height * 3), view = new DataView(bytes.buffer);
  bytes.set([66, 77]);
  for (const [offset, value] of [[2, bytes.length], [10, 54], [14, 40], [18, width], [22, height]])
    view.setUint32(offset!, value!, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, 24, true);
  expect(admitImage(bytes, "image/bmp")).toMatchObject({ pixelWidth: width, pixelHeight: height });
  const context = resourceContext();
  const input = await createPresentation({ slides: [{}] }, context);
  const options = { slide: 1, bytes, contentType: "image/bmp" };
  for (const limited of [resourceContext({ limits: { maxBytes: bytes.length - 1 } }),
    resourceContext({ archiveLimits: { maxEntryBytes: bytes.length - 1 } })]) {
    await expect(addImage(input, options, limited)).rejects.toMatchObject({ code: "resource-limit" });
  }
  const output = await addImage(input, options, context);
  const image = inspectZip(output).find(part => part.name === "ppt/media/image1.bmp")!;
  expect(image.payload.length).toBe(bytes.length);
  expect(Buffer.compare(image.payload, bytes)).toBe(0);
});
