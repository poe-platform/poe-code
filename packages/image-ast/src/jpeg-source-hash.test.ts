import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import {createHash} from "node:crypto";
import { onTestFinished, expect, it, vi } from "vitest";
import {sha256} from "safe-bash-checksum-engine/sha256";
import {PdfDocument, dictGet} from "@poe-code/pdf-ast";

import {PagedStorage} from "@poe-code/safe-fs/storage";
import {decodeJpegImage, encodeJpegImage} from "./codecs/jpeg.js";
import {decodeJpegToStorage} from "./codecs/jpeg-input-storage.js";
import {jpegSourceHash} from "./codecs/jpeg-source.js";
import {embedPdfImage} from "./codecs/pdf-pixels.js";
import {encodePdfFromStorage} from "./codecs/pdf-storage.js";

const encoded = encodeJpegImage({width: 2, height: 1, data: Uint8Array.of(255, 0, 0, 255, 0, 128, 255, 255),
  format: "raw", channels: 3, space: "srgb", depth: "uchar", density: 72, hasAlpha: false});
const original = decodeJpegImage(encoded);

it("preserves JPEG identities across profile and pixel transfer boundaries", () => {
  const bytes = Uint8Array.from({length: 65557}, (_, i) => i * 37 + 11);
  const before = bytes.slice();
  const image = {properties: {comment: "Original identity"}, app1: bytes.subarray(3, 19), icc: bytes.subarray(5)};
  const expected = createHash("sha256").update(JSON.stringify([image.properties, [16, 0, 65552, 0, 0, 0]]))
    .update(image.app1).update(image.icc).update(bytes).digest("hex");
  const hashes = vi.spyOn(sha256, "create");
  try {
    expect(Buffer.from(jpegSourceHash(image).update(bytes).digest()).toString("hex")).toBe(expected);
    expect(bytes).toEqual(before);
    expect(hashes).toHaveBeenCalledTimes(1);
    expect(() => hashes.mock.results[0]!.value.update(new Uint8Array())).toThrow("finalized or destroyed");
  } finally {hashes.mockRestore();}
});

it("releases JPEG hash state if reading metadata fails", () => {
  const stop = new Error("metadata unavailable"), hashes = vi.spyOn(sha256, "create");
  try {
    expect(() => jpegSourceHash({properties: {get comment(): string {throw stop;}}})).toThrow(stop);
    expect(hashes).toHaveBeenCalledTimes(1);
    expect(() => hashes.mock.results[0]!.value.update(new Uint8Array())).toThrow("finalized or destroyed");
  } finally {hashes.mockRestore();}
});

for (const mode of ["unchanged", "profile", "dimensions", "alpha"] as const) {
  it(`releases JPEG hash state after buffered PDF selection: ${mode}`, () => {
    const image = {...original, data: original.data.slice(), jpegSource: {...original.jpegSource!},
      ...(mode === "profile" ? {properties: {comment: "Changed"}} : {}), hasAlpha: mode === "alpha"};
    if (mode === "dimensions") image.jpegSource.width++;
    if (mode === "alpha") image.data[3] = 128;
    const hashes = vi.spyOn(sha256, "create");
    try {
      const document = PdfDocument.create(), handle = embedPdfImage(document, image);
      const stream = document.cos.resolve(handle.xobjectRef);
      expect(stream?.kind).toBe("stream");
      if (stream?.kind !== "stream") throw new Error("Missing PDF image");
      expect(dictGet(stream.dict, "Filter")).toMatchObject({kind: "name", decoded: mode === "unchanged" ? "DCTDecode" : "FlateDecode"});
      if (mode === "unchanged") expect(stream.rawBytes).toEqual(encoded);
      expect(hashes).toHaveBeenCalledTimes(1);
      expect(() => hashes.mock.results[0]!.value.update(new Uint8Array())).toThrow("finalized or destroyed");
    } finally {hashes.mockRestore();}
  });
}

for (const operation of ["decode", "PDF"] as const) for (const failure of ["read", "cancel"] as const) {
  it(`releases retained JPEG hash state after ${operation} ${failure} failure`, async () => {
    const controller = new AbortController(), signal = controller.signal, stop = new Error("pixel source stopped");
    const fixtureFs1 = createMemoryFuseFileSystem();
    onTestFinished(() => fixtureFs1.destroy());
    const storage = new PagedStorage({fs: fixtureFs1, cwd: "/", env: {}, signal}, 1);
    const position = storage.allocate(original.data.length);
    await storage.write(position, original.data, {signal});
    const jpegPosition = storage.allocate(encoded.length);
    await storage.write(jpegPosition, encoded, {signal});
    const hashes = vi.spyOn(sha256, "create"), read = storage.read.bind(storage);
    const reads = vi.spyOn(storage, "read").mockImplementation(async (...args) => {
      if (hashes.mock.calls.length) {
        if (failure === "cancel") controller.abort(stop);
        else throw stop;
      }
      return read(...args);
    });
    try {
      const run = async () => {
        if (operation === "decode") await decodeJpegToStorage({size: encoded.length,
          async read(start, length) {return encoded.subarray(start, start + length);}}, storage, signal);
        else for await (const chunk of encodePdfFromStorage({...original, position,
          storedJpegSource: {...original.jpegSource!, position: jpegPosition, length: encoded.length}}, storage, signal)) {
          expect(chunk.length).toBeLessThanOrEqual(4096);
        }
      };
      await expect(run()).rejects.toThrow(stop);
      expect(hashes).toHaveBeenCalledTimes(1);
      expect(() => hashes.mock.results[0]!.value.update(new Uint8Array())).toThrow("finalized or destroyed");
    } finally {hashes.mockRestore(); reads.mockRestore(); await storage.close();}
  });
}
