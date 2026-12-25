import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { inflateSync } from "node:zlib";
import { expect, it, onTestFinished } from "vitest";
import sharp from "./sharp.js";
import { encodePngImage, decodePngImage } from "./codecs/png.js";
import profiles from "./codecs/png-icc-color-fixtures.json" with { type: "json" };

const pixels = Uint8Array.of(255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255,
  30, 60, 90, 255, 120, 150, 180, 255, 210, 240, 15, 255);
// Sharp 0.34.5 / libvips 8.17.3 converts this sampled sRGB profile: green gets R=1.
const convertedPixels = pixels.slice();
convertedPixels[4] = 1;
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

function exifFields(bytes: Uint8Array): Record<string, string | number> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), little = bytes[0] === 73;
  const result: Record<string, string | number> = {};
  const directory = view.getUint32(4, little);
  for (let index = 0; index < view.getUint16(directory, little); index++) {
    const entry = directory + 2 + index * 12, tag = view.getUint16(entry, little);
    const type = view.getUint16(entry + 2, little), count = view.getUint32(entry + 4, little);
    if (type === 2) {
      const offset = count > 4 ? view.getUint32(entry + 8, little) : entry + 8;
      result[tag] = new TextDecoder().decode(bytes.subarray(offset, offset + count - 1));
    } else if (type === 3) result[tag] = view.getUint16(entry + 8, little);
  }
  return result;
}

// Recorded Sharp 0.34.5 / libvips 8.17.3, independently read with ExifTool:
// replace ImageDescription, remove Artist, retain the input Orientation=6.
for (const route of ["buffer", "stream", "file"] as const) {
  it(`writes the withExif replacement map: ${route}`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const image = sharp(input, route === "buffer" ? undefined : { filesystem: fs, workingDirectory: "/" })
      .withExif({ IFD0: { ImageDescription: "Replacement description" } }).clone().png();
    onTestFinished(() => image.dispose());
    let output: Uint8Array;
    if (route === "file") {
      await image.toFile("/out.png");
      output = await readFuseFile(fs, "/out.png");
    } else if (route === "stream") {
      const parts: Uint8Array[] = [];
      for await (const bytes of image.readable) parts.push(bytes);
      output = new Uint8Array(Buffer.concat(parts));
    } else output = await image.toBuffer();
    const emitted = chunks(output);
    expect(exifFields(emitted.get("eXIf")!)).toMatchObject({ 274: 6, 270: "Replacement description" });
    expect(exifFields(emitted.get("eXIf")!)[315]).toBeUndefined();
    expect(emitted.has("iCCP")).toBe(false);
    expect(emitted.has("iTXt")).toBe(false);
    expect(decodePngImage(output)).toMatchObject({ width: 3, height: 2, data: convertedPixels });
  });
}

function chunks(bytes: Uint8Array): Map<string, Uint8Array> {
  const result = new Map<string, Uint8Array>();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = 8; offset < bytes.length; offset += view.getUint32(offset) + 12) {
    result.set(String.fromCharCode(...bytes.subarray(offset + 4, offset + 8)), bytes.subarray(offset + 8, offset + 8 + view.getUint32(offset)));
  }
  return result;
}

it("writes camera text and GPS rationals into their EXIF directories", async () => {
  // Sharp 0.34.5 / libvips 8.17.3 records these strings and the three GPS fractions.
  const image = sharp(input).withExif({
    IFD0: { Copyright: "Copyright", Software: "Test" },
    IFD2: { DateTimeOriginal: "2026:01:02 03:04:05" },
    IFD3: { GPSLatitudeRef: "N", GPSLatitude: "51/1 30/1 3230/100" }
  }).png();
  onTestFinished(() => image.dispose());
  const profile = chunks(await image.toBuffer()).get("eXIf")!;
  const view = new DataView(profile.buffer, profile.byteOffset, profile.byteLength), little = profile[0] === 73;
  const entry = (directory: number, tag: number): number => {
    for (let i = 0; i < view.getUint16(directory, little); i++) {
      const at = directory + 2 + i * 12;
      if (view.getUint16(at, little) === tag) return at;
    }
    throw new Error(`Missing EXIF tag ${tag}`);
  };
  const root = view.getUint32(4, little);
  expect(exifFields(profile)).toMatchObject({ 305: "Test", 33432: "Copyright" });
  const camera = view.getUint32(entry(root, 0x8769) + 8, little);
  const date = entry(camera, 0x9003), dateOffset = view.getUint32(date + 8, little);
  expect(new TextDecoder().decode(profile.subarray(dateOffset, dateOffset + 20))).toBe("2026:01:02 03:04:05\0");
  const gps = view.getUint32(entry(root, 0x8825) + 8, little);
  expect(profile[entry(gps, 1) + 8]).toBe(78);
  const latitude = entry(gps, 2), offset = view.getUint32(latitude + 8, little);
  expect(view.getUint16(latitude + 2, little)).toBe(5);
  expect(view.getUint32(latitude + 4, little)).toBe(3);
  expect(Array.from({ length: 6 }, (_, i) => view.getUint32(offset + i * 4, little))).toEqual([51, 1, 30, 1, 3230, 100]);
});

it("bounds supplied EXIF and keeps invalid calls from changing the pipeline", async () => {
  const image = sharp(input).withExif({ IFD0: { Artist: "Valid" } }).png();
  onTestFinished(() => image.dispose());
  expect(() => image.withExif({ IFD0: { Artist: "x".repeat(16 * 1024 * 1024) } })).toThrow("EXIF profile exceeds");
  expect(() => image.withExif({ IFD0: { Orientation: "9" } })).toThrow("orientation");
  expect(exifFields(chunks(await image.toBuffer()).get("eXIf")!)[315]).toBe("Valid");
});

it("honors cancellation when writing EXIF with retained storage", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  onTestFinished(() => fs.destroy());
  const image = sharp(input, { filesystem: fs, workingDirectory: "/", signal: controller.signal })
    .withExif({ IFD0: { Artist: "Cancelled" } }).png();
  onTestFinished(() => image.dispose());
  controller.abort(new Error("Cancelled EXIF output"));
  await expect(image.toBuffer()).rejects.toThrow("Cancelled EXIF output");
});

function mergeExifFields(bytes: Uint8Array): Record<string, string | number> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = bytes[0] === 73, result: Record<string, string | number> = {};
  const read = (offset: number) => {
    for (let i = 0; i < view.getUint16(offset, little); i++) {
      const entry = offset + 2 + i * 12, tag = view.getUint16(entry, little);
      const count = view.getUint32(entry + 4, little), value = view.getUint32(entry + 8, little);
      if (tag === 0x8769) { read(value); continue; }
      const name = ({ 0x112: "Orientation", 0x13b: "Artist", 0x10e: "ImageDescription", 0xa001: "ColorSpace", 0x9003: "DateTimeOriginal" } as Record<number, string>)[tag];
      if (!name) continue;
      const start = count <= 4 ? entry + 8 : value;
      result[name] = view.getUint16(entry + 2, little) === 2
        ? new TextDecoder().decode(bytes.subarray(start, start + count - 1)) : view.getUint16(entry + 8, little);
    }
  };
  read(view.getUint32(4, little));
  return result;
}

// Recorded Sharp 0.34.5 / libvips 8.17.3 projections. Merge replaces Artist
// while keeping the original description and ExifIFD; replacement drops both.
for (const route of ["buffer", "stream", "file"] as const) {
  for (const method of ["withExif", "withExifMerge"] as const) it(`${method} writes supplied EXIF through ${route}`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const image = sharp(input, route === "buffer" ? undefined : { filesystem: fs, workingDirectory: "/" })
      [method]({ IFD0: { Artist: "Replacement artist" } }).png();
    onTestFinished(() => image.dispose());
    let output: Uint8Array;
    if (route === "file") {
      await image.toFile("/out.png");
      output = await readFuseFile(fs, "/out.png");
    } else if (route === "stream") {
      const parts: Uint8Array[] = [];
      for await (const part of image.readable) parts.push(part);
      output = new Uint8Array(Buffer.concat(parts));
    } else output = await image.toBuffer();
    const emitted = chunks(output);
    expect(mergeExifFields(emitted.get("eXIf")!)).toEqual({
      Orientation: 6, Artist: "Replacement artist",
      ...(method === "withExifMerge" ? { ImageDescription: "Original description", ColorSpace: 65535 } : {})
    });
    expect(emitted.has("iCCP")).toBe(false);
    expect(emitted.has("iTXt")).toBe(false);
    expect(decodePngImage(output)).toMatchObject({ width: 3, height: 2, data: convertedPixels });
  });
}

it("accumulates supplied EXIF fields without mutating the input or sibling clones", async () => {
  const fields = { IFD0: { Artist: "A" } };
  const image = sharp(input).withExifMerge(fields).png();
  const copy = image.clone().withExifMerge({ IFD0: { ImageDescription: "New description" } });
  fields.IFD0.Artist = "Changed after the call";
  onTestFinished(() => image.dispose()); onTestFinished(() => copy.dispose());
  expect(mergeExifFields(chunks(await image.toBuffer()).get("eXIf")!)).toEqual({ Orientation: 6, Artist: "A", ImageDescription: "Original description", ColorSpace: 65535 });
  expect(mergeExifFields(chunks(await copy.toBuffer()).get("eXIf")!)).toEqual({ Orientation: 6, Artist: "A", ImageDescription: "New description", ColorSpace: 65535 });
  expect(mergeExifFields(exif)).toEqual({ Orientation: 6, Artist: "Original artist", ImageDescription: "Original description", ColorSpace: 65535 });
});

it.each(["abc", "abcd", "An artist with a longer name"])("merges inline and offset EXIF text: %j", async artist => {
  const image = sharp(input).withExifMerge({ IFD0: { Artist: artist } }).png();
  onTestFinished(() => image.dispose());
  expect(mergeExifFields(chunks(await image.toBuffer()).get("eXIf")!)).toEqual({
    Orientation: 6, Artist: artist, ImageDescription: "Original description", ColorSpace: 65535
  });
});

it("writes merged fields when the input has no EXIF", async () => {
  const image = sharp(pixels, { raw: { width: 3, height: 2, channels: 4 } })
    .withExifMerge({ IFD0: { Artist: "New artist" } }).png();
  onTestFinished(() => image.dispose());
  expect(mergeExifFields(chunks(await image.toBuffer()).get("eXIf")!).Artist).toBe("New artist");
});

it("adds a camera field while retaining other fields in both EXIF directories", async () => {
  const image = sharp(input).withExifMerge({ IFD2: { DateTimeOriginal: "2026:12:25 04:00:00" } }).png();
  onTestFinished(() => image.dispose());
  expect(mergeExifFields(chunks(await image.toBuffer()).get("eXIf")!)).toEqual({
    Orientation: 6, Artist: "Original artist", ImageDescription: "Original description",
    ColorSpace: 65535, DateTimeOriginal: "2026:12:25 04:00:00"
  });
});

it("merges big-endian EXIF without losing subdirectories or following next-directory cycles", async () => {
  const big = exif.slice(), view = new DataView(big.buffer);
  big.set([77, 77]);
  view.setUint16(2, 42); view.setUint32(4, 8); view.setUint16(8, 4); view.setUint16(100, 1);
  for (const offset of [10, 22, 34, 46, 102]) {
    const type = directory.getUint16(offset + 2, true);
    view.setUint16(offset, directory.getUint16(offset, true));
    view.setUint16(offset + 2, type); view.setUint32(offset + 4, directory.getUint32(offset + 4, true));
    view.setUint32(offset + 8, 0);
    if (type === 3) view.setUint16(offset + 8, directory.getUint16(offset + 8, true));
    else view.setUint32(offset + 8, directory.getUint32(offset + 8, true));
  }
  view.setUint32(58, 8);
  const source = encodePngImage({ width: 3, height: 2, data: pixels, channels: 3, hasAlpha: false, space: "srgb", orientation: 6, exif: big });
  const image = sharp(source).withExifMerge({ IFD0: { Artist: "Replacement artist" } }).png();
  onTestFinished(() => image.dispose());
  const profile = chunks(await image.toBuffer()).get("eXIf")!;
  expect(mergeExifFields(profile)).toEqual({ Orientation: 6, Artist: "Replacement artist", ImageDescription: "Original description", ColorSpace: 65535 });
  const output = new DataView(profile.buffer, profile.byteOffset, profile.byteLength);
  const little = profile[0] === 73, root = output.getUint32(4, little);
  expect(output.getUint32(root + 2 + output.getUint16(root, little) * 12, little)).toBe(8);
});

it.each(["withExif", "withExifMerge"] as const)("uses the final %s policy and retains earlier supplied fields", async method => {
  const image = sharp(input).withExifMerge({ IFD0: { Artist: "New artist" } })[method]({}).png();
  onTestFinished(() => image.dispose());
  expect(mergeExifFields(chunks(await image.toBuffer()).get("eXIf")!)).toEqual({
    Orientation: 6, Artist: "New artist",
    ...(method === "withExifMerge" ? { ImageDescription: "Original description", ColorSpace: 65535 } : {})
  });
});

it.each([null, [], { IFD0: null }, { IFD0: [] }, { IFD0: { Artist: 42 } }, { IFD0: { Artist: "" } }])("rejects invalid EXIF fields: %j", fields => {
  const image = sharp(input);
  onTestFinished(() => image.dispose());
  expect(() => image.withExifMerge(fields as never)).toThrow();
});

// Sharp 0.34.5 / libvips 8.17.3 (native and WASM): default PNG has no
// EXIF, XMP or ICC; keepMetadata retains all three without rotating pixels.
// keepExif retains Orientation=6, Artist, ImageDescription and ColorSpace=65535
// without XMP or ICC. Compare emitted chunks directly, not our metadata reader.
// keepXmp retains only XMP; default output still converts input colors to sRGB.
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
    expect(decodePngImage(output)).toMatchObject({ width: 3, height: 2, data: keep === "all" || keep === "icc" ? pixels : convertedPixels });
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
  const rotated = new Uint8Array([3, 0, 4, 1, 5, 2].flatMap(index => [...convertedPixels.subarray(index * 4, index * 4 + 4)]));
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
