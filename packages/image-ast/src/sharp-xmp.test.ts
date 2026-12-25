import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";
import sharp from "./sharp.js";
import { decodePngImage, encodePngImage } from "./codecs/png.js";
import profiles from "./codecs/png-icc-color-fixtures.json" with { type: "json" };

const packet = '<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">Replacement title</rdf:li></rdf:Alt></dc:title></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>';
const pixels = Uint8Array.of(255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255,
  30, 60, 90, 255, 120, 150, 180, 255, 210, 240, 15, 255);
// Sharp 0.34.5 / libvips 8.17.3 converts this sampled sRGB profile: green gets R=1.
const convertedPixels = pixels.slice();
convertedPixels[4] = 1;
const exif = Uint8Array.of(73, 73, 42, 0, 8, 0, 0, 0, 1, 0, 18, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0);
const icc = new Uint8Array(Buffer.from(profiles["srgb.icc"], "base64"));
const input = encodePngImage({ width: 3, height: 2, data: pixels, channels: 3,
  hasAlpha: false, space: "srgb", orientation: 6, exif, icc,
  xmp: new TextEncoder().encode(packet.replace("Replacement title", "Audit title")) });

function chunks(bytes: Uint8Array): Map<string, Uint8Array> {
  const result = new Map<string, Uint8Array>();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = 8; offset < bytes.length;) {
    const length = view.getUint32(offset);
    result.set(new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8)), bytes.subarray(offset + 8, offset + 8 + length));
    offset += 12 + length;
  }
  return result;
}

// Sharp 0.34.5 / libvips 8.17.3 (native and WASM), independently projected
// with ExifTool: withXmp emits Replacement title and no EXIF or ICC metadata.
for (const route of ["sync", "buffer", "stream", "file"] as const) {
  it(`writes the supplied XMP packet through ${route}`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const image = sharp(input, route === "buffer" || route === "sync" ? undefined : { filesystem: fs, workingDirectory: "/" })
      .withXmp(packet).png();
    onTestFinished(() => image.dispose());
    let output: Uint8Array;
    if (route === "sync") output = image.toBufferSync();
    else if (route === "file") {
      await image.toFile("/out.png");
      output = await readFuseFile(fs, "/out.png");
    } else if (route === "stream") {
      const parts: Uint8Array[] = [];
      for await (const part of image.readable) parts.push(part);
      output = new Uint8Array(Buffer.concat(parts));
    } else output = await image.toBuffer();
    const emitted = chunks(output);
    expect(new TextDecoder().decode(emitted.get("iTXt")?.subarray(22))).toBe(packet);
    for (const name of ["eXIf", "orNT", "iCCP"]) expect(emitted.has(name)).toBe(false);
    expect(decodePngImage(output)).toMatchObject({ width: 3, height: 2, data: convertedPixels });
  });
}

it.each(["keepExif", "keepIccProfile", "keepMetadata", "withMetadata"] as const)("respects %s before and after replacing XMP", async method => {
  for (const before of [true, false]) {
    const image = sharp(input).png();
    onTestFinished(() => image.dispose());
    if (before) image[method]();
    image.withXmp(packet);
    if (!before) image[method]();
    const emitted = chunks(await image.toBuffer());
    expect(new TextDecoder().decode(emitted.get("iTXt")?.subarray(22))).toBe(packet);
    expect(emitted.has("eXIf")).toBe(method !== "keepIccProfile");
    expect(emitted.has("iCCP")).toBe(method !== "keepExif");
  }
});

it("keeps the latest packet per clone and adds XMP when absent from the input", async () => {
  const image = sharp(pixels, { raw: { width: 3, height: 2, channels: 4 } }).withXmp(packet).png();
  const copy = image.clone().withXmp("<xmp>é中😀</xmp>").keepXmp();
  onTestFinished(() => image.dispose());
  onTestFinished(() => copy.dispose());
  expect(new TextDecoder().decode(chunks(await image.toBuffer()).get("iTXt")?.subarray(22))).toBe(packet);
  expect(new TextDecoder().decode(chunks(await copy.toBuffer()).get("iTXt")?.subarray(22))).toBe("<xmp>é中😀</xmp>");
});

it.each([undefined, null, 42, {}, ""])("rejects invalid XMP: %j", value => {
  const image = sharp(input);
  onTestFinished(() => image.dispose());
  expect(() => image.withXmp(value as never)).toThrow("Expected non-empty string for xmp");
});

it("bounds supplied XMP by its UTF-8 byte length", () => {
  const image = sharp(input);
  onTestFinished(() => image.dispose());
  expect(() => image.withXmp("a".repeat(16 * 1024 * 1024 + 1))).toThrow("XMP profile exceeds 16 MiB");
  expect(() => image.withXmp("中".repeat(6 * 1024 * 1024))).toThrow("XMP profile exceeds 16 MiB");
  expect(() => image.withXmp("a".repeat(16 * 1024 * 1024))).not.toThrow();
});

it("honors cancellation when writing supplied XMP", async () => {
  const controller = new AbortController();
  const image = sharp(input, { signal: controller.signal }).withXmp(packet).png();
  onTestFinished(() => image.dispose());
  controller.abort(new Error("cancel XMP output"));
  await expect(image.toBuffer()).rejects.toThrow("cancel XMP output");
});
