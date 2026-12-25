import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { inflateSync } from "node:zlib";
import { expect, it, onTestFinished } from "vitest";
import sharp from "./sharp.js";
import { encodePngImage, decodePngImage } from "./codecs/png.js";
import profiles from "./codecs/png-icc-color-fixtures.json" with { type: "json" };

const pixels = Uint8Array.of(255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255,
  30, 60, 90, 255, 120, 150, 180, 255, 210, 240, 15, 255);
const icc = new Uint8Array(Buffer.from(profiles["srgb.icc"], "base64"));
const xmp = new TextEncoder().encode('<x:xmpmeta xmlns:x="adobe:ns:meta/"><dc:title xmlns:dc="http://purl.org/dc/elements/1.1/">Audit title</dc:title></x:xmpmeta>');
const exif = new Uint8Array(118), directory = new DataView(exif.buffer);
exif.set([73, 73, 42, 0, 8, 0, 0, 0, 4, 0]);
for (const [offset, tag, type, count, value] of [[10, 0x112, 3, 1, 6], [22, 0x13b, 2, 16, 62], [34, 0x10e, 2, 21, 78], [46, 0x8769, 4, 1, 100], [102, 0xa001, 3, 1, 65535]]) {
  directory.setUint16(offset!, tag!, true); directory.setUint16(offset! + 2, type!, true);
  directory.setUint32(offset! + 4, count!, true); directory.setUint32(offset! + 8, value!, true);
}
exif.set(new TextEncoder().encode("Original artist\0Original description"), 62);
directory.setUint16(100, 1, true);
const input = encodePngImage({ width: 3, height: 2, data: pixels, channels: 3,
  hasAlpha: false, space: "srgb", orientation: 6, exif, icc, xmp,
  properties: { Comment: "Unrelated text" } });

function chunks(bytes: Uint8Array): Map<string, Uint8Array> {
  const result = new Map<string, Uint8Array>();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = 8; offset < bytes.length; offset += view.getUint32(offset) + 12) {
    result.set(String.fromCharCode(...bytes.subarray(offset + 4, offset + 8)), bytes.subarray(offset + 8, offset + 8 + view.getUint32(offset)));
  }
  return result;
}

// Sharp 0.34.5 / libvips 8.17.3 (native and WASM): default PNG has no
// EXIF, XMP or ICC; keepMetadata retains all three without rotating pixels.
// keepExif retains Orientation=6, Artist, ImageDescription and ColorSpace=65535
// without XMP or ICC. Compare emitted chunks directly, not our metadata reader.
// keepXmp retains only XMP, with the same unchanged stored pixels.
for (const route of ["sync", "buffer", "stream", "file"] as const) {
  for (const keep of ["none", "all", "exif", "icc", "xmp"] as const) it(`matches Sharp PNG metadata retention: ${route}, keep=${keep}`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const image = sharp(input, route === "buffer" ? undefined : { filesystem: fs, workingDirectory: "/" }).png();
    onTestFinished(() => image.dispose());
    if (keep === "all") image.keepMetadata();
    if (keep === "exif") image.keepExif();
    if (keep === "icc") image.keepIccProfile();
    if (keep === "xmp") image.keepXmp();
    let output: Uint8Array;
    if (route === "file") {
      await image.toFile("/out.png");
      output = await readFuseFile(fs, "/out.png");
    } else if (route === "stream") {
      const reader = image.readable.getReader(), parts: Uint8Array[] = [];
      try {
        for (;;) { const next = await reader.read(); if (next.done) break; parts.push(next.value); }
      } finally { reader.releaseLock(); }
      output = new Uint8Array(Buffer.concat(parts));
    } else output = route === "sync" ? image.toBufferSync() : await image.toBuffer();
    const emitted = chunks(output);
    if (keep === "all" || keep === "exif") expect(emitted.get("eXIf")).toEqual(exif);
    if (keep === "all") {
      expect(emitted.get("eXIf")).toEqual(exif);
      const profile = emitted.get("iCCP")!;
      expect(new Uint8Array(inflateSync(profile.subarray(profile.indexOf(0) + 2)))).toEqual(icc);
      expect(emitted.get("iTXt")?.subarray(22)).toEqual(xmp);
    } else if (keep === "exif") {
      expect(emitted.has("iCCP")).toBe(false);
      expect(emitted.has("iTXt")).toBe(false);
    } else if (keep === "icc") {
      const profile = emitted.get("iCCP")!;
      expect(new Uint8Array(inflateSync(profile.subarray(profile.indexOf(0) + 2)))).toEqual(icc);
      expect([...emitted.keys()].filter(type => ["eXIf", "iTXt", "zTXt", "tEXt", "orNT"].includes(type))).toEqual([]);
    } else if (keep === "xmp") {
      expect([...emitted.keys()].filter(type => ["eXIf", "iCCP", "iTXt", "zTXt", "tEXt", "orNT"].includes(type))).toEqual(["iTXt"]);
      expect(emitted.get("iTXt")).toEqual(new Uint8Array(Buffer.concat([Buffer.from("XML:com.adobe.xmp\0\0\0\0\0"), xmp])));
      // The chunk map alone would hide additional iTXt chunks.
      expect(Buffer.from(output).includes(Buffer.from("Unrelated text"))).toBe(false);
    } else {
      expect([...emitted.keys()].filter(type => ["eXIf", "iCCP", "iTXt", "zTXt", "tEXt", "orNT"].includes(type))).toEqual([]);
    }
    expect(decodePngImage(output)).toMatchObject({ width: 3, height: 2, data: pixels });
    expect((await image.metadata()).orientation).toBe(6);
  });
}

it.each([
  { methods: ["keepExif", "keepExif"], icc: false, xmp: false },
  { methods: ["keepExif", "keepXmp"], icc: false, xmp: true },
  { methods: ["keepXmp", "keepExif"], icc: false, xmp: true },
  { methods: ["keepExif", "keepIccProfile"], icc: true, xmp: false },
  { methods: ["keepIccProfile", "keepExif"], icc: true, xmp: false },
  { methods: ["keepExif", "keepMetadata"], icc: true, xmp: true },
  { methods: ["keepMetadata", "keepExif"], icc: true, xmp: true },
  { methods: ["keepExif", "withMetadata"], icc: true, xmp: true },
  { methods: ["withMetadata", "keepExif"], icc: true, xmp: true }
] as const)("composes EXIF retention across cloning: $methods", async test => {
  const original = sharp(input).png();
  onTestFinished(() => original.dispose());
  original[test.methods[0]]();
  const image = original.clone();
  onTestFinished(() => image.dispose());
  image[test.methods[1]]();
  const emitted = chunks(await image.toBuffer());
  expect(emitted.get("eXIf")).toEqual(exif);
  expect(emitted.has("iCCP")).toBe(test.icc);
  expect(emitted.has("iTXt")).toBe(test.xmp);
});

it("preserves XMP selection through cloning without changing the original", async () => {
  const original = sharp(input).png();
  const selected = original.clone().keepXmp().keepXmp().clone();
  onTestFinished(() => original.dispose());
  onTestFinished(() => selected.dispose());
  expect(chunks(await original.toBuffer()).has("iTXt")).toBe(false);
  const emitted = chunks(await selected.toBuffer());
  expect(emitted.get("iTXt")?.subarray(22)).toEqual(xmp);
  expect(emitted.has("eXIf")).toBe(false);
  expect(emitted.has("iCCP")).toBe(false);
});

it.each([true, false])("combines keepXmp with keepMetadata in either order (XMP first=%s)", async first => {
  const image = sharp(input).png();
  onTestFinished(() => image.dispose());
  if (first) image.keepXmp().keepMetadata();
  else image.keepMetadata().keepXmp();
  const emitted = chunks(await image.toBuffer());
  expect(emitted.get("eXIf")).toEqual(exif);
  expect(emitted.has("iCCP")).toBe(true);
  expect(emitted.get("iTXt")?.subarray(22)).toEqual(xmp);
});

it("retains explicit orientation and density across cloning and repeated metadata options", async () => {
  const image = sharp(input).png().withMetadata({ orientation: 3 }).withMetadata({ density: 144 }).clone();
  onTestFinished(() => image.dispose());
  const emitted = chunks(await image.toBuffer());
  expect(emitted.has("eXIf")).toBe(true);
  expect(emitted.get("orNT")).toEqual(Uint8Array.of(3));
  expect(emitted.has("pHYs")).toBe(true);
});

it.each([false, true])("uses input orientation before removing output metadata (keepXmp=%s)", async keepXmp => {
  const image = sharp(input).clone().autoOrient().png();
  onTestFinished(() => image.dispose());
  if (keepXmp) image.keepXmp();
  const output = await image.toBuffer();
  expect(chunks(output).has("eXIf")).toBe(false);
  expect(chunks(output).has("orNT")).toBe(false);
  expect(chunks(output).has("iTXt")).toBe(keepXmp);
  const rotated = new Uint8Array([3, 0, 4, 1, 5, 2].flatMap(index => [...pixels.subarray(index * 4, index * 4 + 4)]));
  expect(decodePngImage(output)).toMatchObject({ width: 2, height: 3, data: rotated });
});

// Recorded Sharp 0.34.5 / libvips 8.17.3 expectations: keepIccProfile
// retains only ICC; the keep methods add their requested metadata independently.
for (const methods of [
  ["keepIccProfile"],
  ["keepIccProfile", "keepIccProfile"],
  ["keepExif", "keepIccProfile"],
  ["keepIccProfile", "keepExif"],
  ["keepXmp", "keepIccProfile"],
  ["keepIccProfile", "keepXmp"],
  ["keepExif", "keepIccProfile", "keepXmp"],
  ["keepMetadata", "keepIccProfile"],
  ["keepIccProfile", "keepMetadata"],
  ["withMetadata", "keepIccProfile"],
  ["keepIccProfile", "withMetadata"]
] as const) {
  it(`retains requested PNG metadata: ${methods.join(" + ")}`, async () => {
    const image = sharp(input);
    onTestFinished(() => image.dispose());
    for (const method of methods) image[method]();
    const copy = image.clone().png();
    onTestFinished(() => copy.dispose());
    const output = await copy.toBuffer(), emitted = chunks(output);
    const all = methods.some(method => method === "keepMetadata" || method === "withMetadata");
    const keepExif = all || methods.some(method => method === "keepExif");
    const keepXmp = all || methods.some(method => method === "keepXmp");
    const profile = emitted.get("iCCP");
    expect(profile).toBeDefined();
    expect(new Uint8Array(inflateSync(profile!.subarray(profile!.indexOf(0) + 2)))).toEqual(icc);
    expect(emitted.get("eXIf")).toEqual(keepExif ? exif : undefined);
    expect(emitted.has("orNT")).toBe(keepExif);
    expect(emitted.get("iTXt")?.subarray(22)).toEqual(keepXmp ? xmp : undefined);
    expect(emitted.has("zTXt")).toBe(false);
    expect(emitted.has("tEXt")).toBe(false);
    expect(decodePngImage(output)).toMatchObject({ width: 3, height: 2, data: pixels });
  });
}

it("does not synthesize XMP for an input without it", async () => {
  const bytes = encodePngImage({ width: 3, height: 2, data: pixels, channels: 3,
    hasAlpha: false, space: "srgb", exif, icc });
  const image = sharp(bytes).keepXmp().png();
  onTestFinished(() => image.dispose());
  const emitted = chunks(await image.toBuffer());
  expect(emitted.has("iTXt")).toBe(false);
  expect(emitted.has("eXIf")).toBe(false);
  expect(emitted.has("iCCP")).toBe(false);
});
