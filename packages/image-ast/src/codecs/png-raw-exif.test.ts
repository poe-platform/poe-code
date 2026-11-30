import { deflateSync } from "node:zlib";
import { expect, it } from "vitest";
import { decodeImage, encodeImage, readImageMetadata } from "./index.js";
import { makeChunk } from "./png-chunks.js";
import { readPngMetadataFromSource } from "./png-storage.js";
import type { RgbaImage } from "../ast.js";

// Raw profile bytes from Pillow's exif_imagemagick_orientation.png.
const hex = "4578696600004d4d002a00000008000101120003000000010003000000000000";
const exif = new Uint8Array(Buffer.from(hex.slice(12), "hex"));
const raster: RgbaImage = { width: 2, height: 1, data: Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 255), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true };
const png = encodeImage(raster, { format: "png" }).data;
const withChunks = (...chunks: Uint8Array[]) => new Uint8Array(Buffer.concat([png.subarray(0, -12), ...chunks, png.subarray(-12)]));
const profile = `\nexif\n      32\n${hex}\n`;

for (const retained of [false, true]) {
  const metadata = async (bytes: Uint8Array) => retained
    ? readPngMetadataFromSource({ size: bytes.length, async read(position, length) { return bytes.slice(position, position + length); } }, new AbortController().signal)
    : readImageMetadata(bytes);

  it.each(["tEXt", "zTXt", "iTXt"])(`reads raw EXIF in %s (retained=${retained})`, async type => {
    const chunk = type === "tEXt" ? makeChunk(type, Buffer.from(`Raw profile type exif\0${profile}`))
      : makeChunk(type, Buffer.concat([Buffer.from(`Raw profile type exif\0${type === "zTXt" ? "\0" : "\x01\0\0\0"}`), deflateSync(profile)]));
    const input = withChunks(chunk);
    expect(await metadata(input)).toMatchObject({ orientation: 3, exif });
    const image = decodeImage(input);
    expect(image).toMatchObject({ orientation: 3, exif, data: raster.data });
    expect(await metadata(encodeImage(image, { format: "png" }).data)).toMatchObject({ orientation: 3, exif });
  });

  it.each([
    ["missing framing", `exif\n32\n${hex}\n`],
    ["nonempty opening line", `text\nexif\n32\n${hex}\n`],
    ["wrong profile label", `\nxmp\n32\n${hex}\n`],
    ...["", "0", "31", "33", "-32", "32.0", "0x20", "999999999999999999"].map(length => [`length ${length}`, `\nexif\n${length}\n${hex}\n`]),
    ["non-hex", profile.replace("4578", "45zz")],
    ["odd hex", profile.replace(hex, hex.slice(1))],
    ["trailing data", profile + "00"],
    ["non-EXIF bytes", "\nexif\n4\n74657874\n"]
  ])(`ignores malformed raw EXIF: %s (retained=${retained})`, async (_name, value) => {
    const input = withChunks(makeChunk("tEXt", Buffer.from(`Raw profile type exif\0${value}`)));
    const result = await metadata(input);
    expect(result.exif).toBeUndefined();
    expect(result.orientation).toBeUndefined();
    expect(decodeImage(input).data).toEqual(raster.data);
  });

  it(`accepts uppercase wrapped hex and TIFF without an Exif prefix (retained=${retained})`, async () => {
    const value = `\nexif\n26\n${hex.slice(12, 32).toUpperCase()}\n${hex.slice(32).toUpperCase()}\n`;
    expect(await metadata(withChunks(makeChunk("tEXt", Buffer.from(`Raw profile type exif\0${value}`)))))
      .toMatchObject({ orientation: 3, exif });
  });

  it(`keeps ordinary text out of EXIF metadata (retained=${retained})`, async () => {
    const input = withChunks(makeChunk("tEXt", Buffer.from(`comment\0${profile}`)));
    expect((await metadata(input)).exif).toBeUndefined();
    expect((await metadata(input)).properties?.comment).toBe(profile);
  });

  it.each([false, true])(`preserves eXIf alongside malformed raw EXIF (raw first=%s, retained=${retained})`, async first => {
    const raw = makeChunk("tEXt", Buffer.from(`Raw profile type exif\0${profile}zz`));
    const standard = makeChunk("eXIf", exif);
    expect(await metadata(withChunks(...(first ? [raw, standard] : [standard, raw])))).toMatchObject({ orientation: 3, exif });
  });
}
