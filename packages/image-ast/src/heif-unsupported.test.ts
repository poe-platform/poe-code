import { expect, it } from "vitest";
import { decodeHeifImage, readHeifMetadata } from "./codecs/heif.js";
import { decodeHeifToStorage } from "./codecs/heif-storage.js";
import { heifFixtures } from "./heif-fixtures.js";

it.each(Object.entries(heifFixtures))("rejects real %s pixels while retaining metadata", async (format, fixture) => {
  const bytes = Buffer.from(fixture, "base64");
  expect(readHeifMetadata(bytes)).toMatchObject({ format, width: 70, height: 46 });
  expect(() => decodeHeifImage(bytes)).toThrow("Unsupported HEIF/HEIC/AVIF compression");
  await expect(decodeHeifToStorage({
    size: bytes.length,
    async read(position, length) { return bytes.slice(position, position + length); }
  }, {
    allocate() { return 0; },
    async read(_position, length) { return new Uint8Array(length); },
    async write() { throw new Error("must not write fabricated pixels"); }
  }, new AbortController().signal)).rejects.toThrow("Unsupported HEIF/HEIC/AVIF compression");
});
