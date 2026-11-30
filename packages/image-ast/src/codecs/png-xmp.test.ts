import { deflateSync } from "node:zlib";
import { expect, it } from "vitest";
import { decodeImage, encodeImage, readImageMetadata } from "./index.js";
import { buildExifApp1Segment } from "./exif.js";
import { readPngMetadataFromSource } from "./png-storage.js";
import { makeChunk } from "./png-chunks.js";
import type { RgbaImage } from "../ast.js";

const raster: RgbaImage = { width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255), format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true };
const profile = Buffer.from('<x:xmpmeta xmlns:x="adobe:ns:meta/">雪</x:xmpmeta>\n');
const png = encodeImage(raster, { format: "png" }).data;
const withChunk = (chunk: Uint8Array) => new Uint8Array(Buffer.concat([png.subarray(0, -12), chunk, png.subarray(-12)]));

for (const type of ["tEXt", "zTXt", "iTXt"] as const) {
  it(`reads and rewrites exact XMP bytes from ${type}`, () => {
    const raw = Buffer.from(`\nxmp\n${profile.length}\n${profile.toString("hex")}\n`);
    const chunk = type === "iTXt"
      ? makeChunk(type, Buffer.concat([Buffer.from("XML:com.adobe.xmp\0\0\0\0\0"), profile]))
      : makeChunk(type, Buffer.concat([Buffer.from(`Raw profile type xmp\0${type === "zTXt" ? "\0" : ""}`), type === "zTXt" ? deflateSync(raw) : raw]));
    const input = withChunk(chunk);
    expect(readImageMetadata(input).xmp).toEqual(new Uint8Array(profile));
    const image = decodeImage(input);
    expect(image.xmp).toEqual(new Uint8Array(profile));
    expect(readImageMetadata(encodeImage(image, { format: "png" }).data).xmp).toEqual(new Uint8Array(profile));
  });
}

it("reads compressed standard XMP without altering bytes", () => {
  const input = withChunk(makeChunk("iTXt", Buffer.concat([Buffer.from("XML:com.adobe.xmp\0\x01\0\0\0"), deflateSync(profile)])));
  expect(readImageMetadata(input).xmp).toEqual(new Uint8Array(profile));
});

it.each(["999999999999999999", "-1", "NaN", "1.5", "0x1", "2"])("ignores raw XMP with invalid length %s", length => {
  const input = withChunk(makeChunk("tEXt", Buffer.from(`Raw profile type xmp\0\nxmp\n${length}\n61\n`)));
  expect(readImageMetadata(input).xmp).toBeUndefined();
});

it("ignores non-hex raw XMP without losing the image", () => {
  const input = withChunk(makeChunk("tEXt", Buffer.from("Raw profile type xmp\0\nxmp\n2\n61zz\n")));
  expect(readImageMetadata(input).xmp).toBeUndefined();
  expect(decodeImage(input).data).toEqual(raster.data);
});

const tiffNamespace = "http://ns.adobe.com/tiff/1.0/";
const xmpInput = (xml: string, exif?: number, xmpFirst = false) => {
  const chunks = [makeChunk("iTXt", Buffer.from(`XML:com.adobe.xmp\0\0\0\0\0${xml}`))];
  if (exif !== undefined) chunks[xmpFirst ? "push" : "unshift"](makeChunk("eXIf", buildExifApp1Segment({ orientation: exif }).subarray(6)));
  return withChunk(Buffer.concat(chunks));
};

for (const retained of [false, true]) {
  const metadata = async (bytes: Uint8Array) => retained
    ? readPngMetadataFromSource({ size: bytes.length, async read(position, length) { return bytes.slice(position, position + length); } }, new AbortController().signal)
    : readImageMetadata(bytes);

  it.each([
    `<r xmlns:tiff="${tiffNamespace}"><tiff:Orientation>3</tiff:Orientation></r>`,
    `<r xmlns:other="${tiffNamespace}" other:Orientation="3"/>`,
    `<Orientation xmlns="${tiffNamespace}"> 3 </Orientation>`,
    `<r xmlns:t="${tiffNamespace}" t:Orientation="&#51;"/>`,
    `<r xmlns:t="${tiffNamespace}"><t:Orientation><![CDATA[3]]></t:Orientation></r>`,
    `<r xmlns:t="urn:other"><child xmlns:t="${tiffNamespace}" t:Orientation='3'/></r>`,
    `<?xpacket begin="\uFEFF"?><r xmlns:t="${tiffNamespace}" t:Orientation="3"><note>雪</note><t:Orientation>3</t:Orientation></r><?xpacket end="w"?>`
  ])(`reads namespace-qualified XMP orientation (retained=${retained}): %s`, async xml => {
    const input = xmpInput(xml);
    expect((await metadata(input)).orientation).toBe(3);
    expect(decodeImage(input)).toMatchObject({ orientation: 3, data: raster.data });
    const output = encodeImage({ ...decodeImage(input), orientation: 1 }, { format: "png" }).data;
    const saved = await metadata(output);
    expect(saved.orientation).toBe(1);
    // Reading only XMP proves that the saved packet agrees with normalized pixels.
    expect((await metadata(xmpInput(new TextDecoder().decode(saved.xmp)))).orientation).toBe(1);
  });

  it.each([1, 6])(`prefers EXIF %s regardless of chunk order (retained=${retained})`, async orientation => {
    for (const xmpFirst of [false, true]) {
      expect((await metadata(xmpInput(`<r xmlns:t="${tiffNamespace}" t:Orientation="3"/>`, orientation, xmpFirst))).orientation).toBe(orientation);
    }
  });

  it.each([
    `<r xmlns:tiff="urn:other"><tiff:Orientation>3</tiff:Orientation></r>`,
    `<r xmlns="${tiffNamespace}" Orientation="3"/>`,
    `<r xmlns:t="${tiffNamespace}"><t:Orientation><value>3</value></t:Orientation></r>`,
    `<r xmlns:t="${tiffNamespace}"><child xmlns:t="urn:other" t:Orientation="3"/></r>`,
    `<r xmlns:t="${tiffNamespace}"><t:Orientation>3</t:Orientation>`,
    `<!DOCTYPE r SYSTEM "https://example.invalid/orientation.dtd"><r xmlns:t="${tiffNamespace}" t:Orientation="3"/>`,
    `<!DOCTYPE r [<!ENTITY orientation "3">]><r xmlns:t="${tiffNamespace}" t:Orientation="&orientation;"/>`,
    ...["0", "9", "-1", "3.0", "0x3", "NaN", "", "3junk"].map(value => `<r xmlns:t="${tiffNamespace}" t:Orientation="${value}"/>`)
  ])(`ignores invalid XMP orientation without losing pixels or profile (retained=${retained}): %s`, async xml => {
    const input = xmpInput(xml);
    const result = await metadata(input);
    expect(result.orientation).toBeUndefined();
    expect(new TextDecoder().decode(result.xmp)).toBe(xml);
    expect(decodeImage(input).data).toEqual(raster.data);
  });
}

it.each([1, 2, 3, 4, 5, 6, 7, 8])("reads XMP orientation %s without rotating stored pixels", orientation => {
  const input = xmpInput(`<r xmlns:t="${tiffNamespace}" t:Orientation="${orientation}"/>`);
  expect(decodeImage(input)).toMatchObject({ orientation, data: raster.data });
});

it("uses XMP when EXIF has no valid orientation", () => {
  const input = xmpInput(`<r xmlns:t="${tiffNamespace}" t:Orientation="3"/>`, 0);
  expect(readImageMetadata(input).orientation).toBe(3);
});
