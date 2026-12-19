import { expect, it } from "vitest";
import { decodeHeifImage, encodeHeifImage, readHeifMetadata } from "./codecs/heif.js";
import { decodeImage } from "./codecs/index.js";

it("writes and round-trips HEIF color and content-light properties", () => {
  const image = decodeImage(undefined, { create: { width: 2, height: 2, channels: 4, background: "red" } });
  const properties = { "heic:cicp": "1/13/6/1", "heic:clli": "1000,400" };
  const encoded = encodeHeifImage({ ...image, properties }, { format: "avif" });
  expect(readHeifMetadata(encoded).properties).toEqual(properties);
  const decoded = decodeHeifImage(encoded);
  expect(decoded).toMatchObject({ width: 2, height: 2, properties });
  expect(readHeifMetadata(encodeHeifImage(decoded, { format: "avif" })).properties).toEqual(properties);
});

it.each(["65536,400", "1000,65536", "-1,400", "1000", "1.5,400", "1e3,400", "0x10,400", ",400", "1000,400,1"])("rejects invalid content-light fields %s", clli => {
  const image = decodeImage(undefined, { create: { width: 1, height: 1, channels: 3, background: "red" } });
  expect(() => encodeHeifImage({ ...image, properties: { "heic:clli": clli } }, { format: "avif" })).toThrow("heic:clli");
});

it("accepts decimal content-light fields with whitespace and an explicit plus", () => {
  const image = decodeImage(undefined, { create: { width: 1, height: 1, channels: 3, background: "red" } });
  expect(readHeifMetadata(encodeHeifImage({ ...image, properties: { "heic:clli": " +1000, 400 " } }, { format: "avif" })).properties)
    .toEqual({ "heic:clli": "1000,400" });
});
