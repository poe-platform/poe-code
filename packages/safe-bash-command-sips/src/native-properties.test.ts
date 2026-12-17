import { expect, it } from "vitest";
import { decodeImage, encodeImage, readImageMetadata, type RgbaImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { runSipsCli } from "./index.js";
import { readIccDescription } from "./icc-description.js";
import nativeTiff from "./native-properties-tiff.json" with { type: "json" };

const image: RgbaImage = { width: 2, height: 1, channels: 3, data: new Uint8Array([255, 0, 0, 255, 255, 0, 0, 255]), format: "png", depth: "uchar", space: "srgb", density: 72, hasAlpha: false };
const values = { creation: "2024:01:02 03:04:05", software: "Image editor", description: "A&B", copyright: "Owner", make: "Camera" };

function exif(): Uint8Array {
  const entries = [[306, values.creation], [305, values.software], [270, values.description], [33432, values.copyright], [271, values.make]] as const;
  const bytes = new Uint8Array(256), view = new DataView(bytes.buffer);
  bytes.set([73, 73, 42, 0, 8, 0, 0, 0]);
  view.setUint16(8, entries.length, true);
  let offset = 10 + entries.length * 12 + 4;
  for (const [index, [tag, value]] of entries.entries()) {
    const entry = 10 + index * 12, text = new TextEncoder().encode(value + "\0");
    view.setUint16(entry, tag, true);
    view.setUint16(entry + 2, 2, true);
    view.setUint32(entry + 4, text.length, true);
    if (text.length <= 4) bytes.set(text, entry + 8);
    else { view.setUint32(entry + 8, offset, true); bytes.set(text, offset); offset += text.length; }
  }
  return bytes.subarray(0, offset);
}

function profile(type: "desc" | "mluc"): Uint8Array {
  const text = "Test RGB", dataOffset = type === "desc" ? 12 : 28;
  const encoded = type === "desc" ? new TextEncoder().encode(text + "\0") : Uint8Array.from([...text].flatMap(char => [0, char.charCodeAt(0)]));
  const bytes = new Uint8Array(144 + dataOffset + encoded.length), view = new DataView(bytes.buffer);
  view.setUint32(0, bytes.length);
  bytes.set(new TextEncoder().encode("acsp"), 36);
  view.setUint32(128, 1);
  bytes.set(new TextEncoder().encode("desc"), 132);
  view.setUint32(136, 144); view.setUint32(140, bytes.length - 144);
  bytes.set(new TextEncoder().encode(type), 144);
  view.setUint32(152, type === "desc" ? encoded.length : 1);
  if (type === "mluc") {
    view.setUint32(156, 12); bytes.set(new TextEncoder().encode("enUS"), 160);
    view.setUint32(164, encoded.length); view.setUint32(168, 28);
  }
  bytes.set(encoded, 144 + dataOffset);
  return bytes;
}

// Documented sips image properties; native TIFF/EXIF tags and ICC descriptions,
// without the private sips property payload.
for (const retained of [false, true]) {
  it(`inspects native properties without changing images (retained=${retained})`, async () => {
    const bytes = encodeImage({ ...image, exif: exif(), icc: profile("desc"), resolution: { x: 300, y: 150, unit: "inch" } }, { format: "jpeg", quality: 60 }).data;
    expect(readImageMetadata(bytes)).toMatchObject({ quality: 60, resolution: { x: 300, y: 150 } });
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/photo.jpg", bytes);
    const files = new Map([["/photo.jpg", bytes]]), input = retained ? { filesystem: fs, cwd: "/" } : files;
    const expected = { ...values, profile: "Test RGB", formatOptions: "60", dpiWidth: "300.000", dpiHeight: "150.000", pixelWidth: "2" };
    const result = await runSipsCli([...Object.keys(expected).flatMap(key => ["-g", key]), "/photo.jpg"], input);
    expect(result).toEqual({ exitCode: 0, stderr: "", stdout: "/photo.jpg\n" + Object.entries(expected).map(([key, value]) => `  ${key}: ${value}\n`).join("") });
    const all = await runSipsCli(["-g", "all", "/photo.jpg"], input);
    const xml = await runSipsCli(["-g", "allxml", "/photo.jpg"], input);
    expect(all).toMatchObject({ exitCode: 0, stderr: "" });
    expect(xml).toMatchObject({ exitCode: 0, stderr: "" });
    for (const [key, value] of Object.entries(expected)) expect(all.stdout).toContain(`  ${key}: ${value}\n`);
    expect(xml.stdout).toContain("<key>description</key>\n  <string>A&amp;B</string>");
    expect(xml.stdout).toContain("<key>profile</key>\n  <string>Test RGB</string>");
    expect(xml.stdout).toContain("<key>dpiHeight</key>\n  <real>150</real>");
    expect(files).toEqual(new Map([["/photo.jpg", bytes]]));
    expect(await readFuseFile(fs, "/photo.jpg")).toEqual(bytes);
  });
}

it("lists native keys and keeps missing metadata and explicit overrides", async () => {
  const help = await runSipsCli(["--helpProperties"], new Map());
  expect(help).toMatchObject({ exitCode: 0, stderr: "" });
  for (const key of [...Object.keys(values), "profile"]) expect(help.stdout.split("\n")).toContain(key);
  const plain = encodeImage(image, { format: "png" }).data;
  expect(await runSipsCli(["-g", "creation", "-g", "profile", "-g", "formatOptions", "-g", "dpiHeight", "plain"], new Map([["plain", plain]])))
    .toEqual({ exitCode: 0, stderr: "", stdout: "plain\n  creation: <nil>\n  profile: <nil>\n  formatOptions: default\n  dpiHeight: 72.000\n" });
  const tagged = encodeImage({ ...image, exif: exif() }, { format: "png" }).data;
  const overridden = new Map([["image", tagged]]);
  expect((await runSipsCli(["-s", "description", "Override", "-d", "copyright", "image"], overridden)).exitCode).toBe(0);
  expect((await runSipsCli(["-g", "description", "-g", "copyright", "image"], overridden)).stdout)
    .toBe("image\n  description: Override\n  copyright: <nil>\n");
});

it("reads PNG text, localized profiles, and densities in meters", async () => {
  const bytes = encodeImage({ ...image, properties: { "Creation Time": values.creation, Software: values.software, Description: values.description, Copyright: values.copyright }, icc: profile("mluc"), resolution: { x: 10000, y: 5000, unit: "meter" } }, { format: "png" }).data;
  const result = await runSipsCli(["-g", "all", "image"], new Map([["image", bytes]]));
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  for (const [key, value] of Object.entries(values).filter(([key]) => key !== "make")) expect(result.stdout).toContain(`  ${key}: ${value}\n`);
  expect(result.stdout).toContain("  profile: Test RGB\n");
  expect(result.stdout).toContain("  dpiWidth: 254.000\n  dpiHeight: 127.000\n");
});

it.each([["lzw", "lzw"], ["packbits", "packbits"], ["none", "default"]] as const)("reports TIFF %s compression", async (compression, expected) => {
  const bytes = encodeImage({ ...image, resolution: { x: 100, y: 50, unit: "cm" } }, { format: "tiff", tiffCompression: compression }).data;
  expect(await runSipsCli(["-g", "formatOptions", "-g", "dpiWidth", "-g", "dpiHeight", "image"], new Map([["image", bytes]])))
    .toEqual({ exitCode: 0, stderr: "", stdout: `image\n  formatOptions: ${expected}\n  dpiWidth: 254.000\n  dpiHeight: 127.000\n` });
});

it("ignores invalid ICC offsets without losing neighboring properties", async () => {
  const icc = profile("desc");
  new DataView(icc.buffer).setUint32(136, 0xffffffff);
  const bytes = encodeImage({ ...decodeImage(encodeImage(image, { format: "png" }).data), icc }, { format: "png" }).data;
  expect(await runSipsCli(["-g", "profile", "-g", "pixelWidth", "image"], new Map([["image", bytes]])))
    .toEqual({ exitCode: 0, stderr: "", stdout: "image\n  profile: <nil>\n  pixelWidth: 2\n" });
});

it.each(["desc", "mluc"] as const)("bounds every truncated ICC %s description", type => {
  const bytes = profile(type);
  for (let length = 0; length < bytes.length; length++) expect(readIccDescription(bytes.subarray(0, length))).toBeUndefined();
  for (const offset of [128, 136, 140, 152, ...(type === "mluc" ? [156, 164, 168] : [])]) {
    const malformed = bytes.slice();
    new DataView(malformed.buffer).setUint32(offset, 0xffffffff);
    expect(readIccDescription(malformed)).toBeUndefined();
  }
  const padded = new Uint8Array(bytes.length + 7);
  padded.set(bytes, 7);
  expect(readIccDescription(padded.subarray(7))).toBe("Test RGB");
});

it("reads native TIFF text tags", async () => {
  // Little-endian TIFF IFD0 DateTime, Software, ImageDescription, Copyright and Make.
  const bytes = Buffer.from(nativeTiff, "base64");
  const result = await runSipsCli([...Object.keys(values).flatMap(key => ["-g", key]), "image"], new Map([["image", bytes]]));
  expect(result).toEqual({ exitCode: 0, stderr: "", stdout: "image\n" + Object.entries(values).map(([key, value]) => `  ${key}: ${value}\n`).join("") });
});
