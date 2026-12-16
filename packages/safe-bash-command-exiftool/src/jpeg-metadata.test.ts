import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolArguments, createExiftoolCommand, inspectJpeg, editJpeg, evalSyncExiftool } from "./index.js";

// Recorded from ExifTool 13.59 at the registry's pinned source revision, -j -n.
const cases = [
  { file: "Nikon.jpg", expected: { Make: "NIKON", MakerNoteVersion: "0100", Quality: "FINE  ", WhiteBalance: "AUTO        ", Sharpness: "AUTO  ", FocusMode: "AF-C  " } },
  { file: "FujiFilm.jpg", expected: { Make: "FUJIFILM", Quality: "NORMAL ", WhiteBalance: 0, Sharpness: 3, FocusMode: 0, Version: "0130", FujiFlashMode: 3, PictureMode: 0 } },
  { file: "Canon.jpg", expected: { MeteringMode: 5, Flash: 0, ExifImageWidth: 160,
    CanonFirmwareVersion: "Firmware Version 1.1.1", SerialNumber: 560018150, Make: "Canon" } },
  { file: "GPS.jpg", expected: { ExposureProgram: 4, GPSLatitude: 54.9896666666667,
    GPSLongitude: -1.91416666666667, GPSLatitudeRef: "N", GPSVersionID: "2 0 0 0", ThumbnailLength: 28 } },
  { file: "IPTC.jpg", expected: { Headline: "No headline", Keywords: ["ExifTool", "Test", "IPTC"],
    "Caption-Abstract": "A witty caption", "By-line": "Phil Harvey" } },
  { file: "XMP.jpg", expected: { Title: "Test IPTC picture", Creator: "Phil Harvey",
    Description: "UTF-16 (big-endian) encoded XMP", Rights: "Copyright 2004 Phil Harvey",
    ProfileDescription: "sRGB IEC61966-2.1", ProfileCopyright: "Copyright (c) 1998 Hewlett-Packard Company",
    ProfileVersion: 528, ColorSpaceData: "RGB " } },
];
const signal = new AbortController().signal;
for (const { file, expected } of cases) {
  const input = new Uint8Array(await readFile(new URL("./fixtures/jpeg-metadata/" + file, import.meta.url)));
  for (const route of ["cli", "sdk", "sync"]) test(`${file}: extracts recorded JPEG metadata through ${route}`, async () => {
    const args = ["-j", "-n", ...Object.keys(expected).map(name => "-" + name), "input.jpg"];
    let stdout = "", stderr = "";
    if (route === "sync") {
      stdout = evalSyncExiftool(undefined, args, () => input) ?? "";
    } else {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.jpg", input);
      const typed = route === "sdk" ? createExiftoolArguments({ files: ["input.jpg"], tags: Object.keys(expected), format: "json", numeric: true }, { signal }) : undefined;
      const result = await createExiftoolCommand().execute({ command: "exiftool", args: typed?.args ?? args,
        ...(typed ? { argumentValues: typed } : {}), fs, cwd: "/", env: {}, signal,
        stdin: (async function* () {})(), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(await readFuseFile(fs, "/input.jpg"), input);
      await assert.rejects(readFuseFile(fs, "/input.jpg_original"));
    }
    assert.deepEqual(JSON.parse(stdout), [{ SourceFile: "input.jpg", ...expected }]);
  });
  test(`${file}: an Artist edit preserves the other metadata`, () => {
    const before = inspectJpeg(input, { signal }).tags;
    const edited = editJpeg(input, [{ name: "Artist", operation: "set", value: "Editor" }], { signal });
    const after = inspectJpeg(edited, { signal }).tags;
    for (const tag of before.filter(tag => Object.hasOwn(expected, tag.name))) {
      assert.equal(after.find(candidate => candidate.name === tag.name && candidate.group === tag.group)?.value, tag.value, tag.name);
    }
    assert.equal(after.find(tag => tag.name === "Artist")?.value, "Editor");
  });
}

function app(marker: number, payload: Uint8Array): Uint8Array {
  return Uint8Array.from([255, marker, (payload.length + 2) >>> 8, (payload.length + 2) & 255, ...payload]);
}
const gpsImage = new Uint8Array(await readFile(new URL("./fixtures/jpeg-metadata/GPS.jpg", import.meta.url)));
const xmpImage = new Uint8Array(await readFile(new URL("./fixtures/jpeg-metadata/XMP.jpg", import.meta.url)));
const thumbnail = gpsImage.subarray(1050, 1078);
const iccStart = Buffer.from(xmpImage).indexOf("ICC_PROFILE\0");
const iccLength = xmpImage[iccStart - 2]! * 256 + xmpImage[iccStart - 1]! - 16;
const profile = xmpImage.subarray(iccStart + 14, iccStart + 14 + iccLength);

for (const [name, input, expected] of [["ThumbnailImage", gpsImage, thumbnail], ["ICC_Profile", xmpImage, profile]] as const) {
  test(`binary ${name} returns the original bytes through the public command`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.jpg", input);
    const chunks: Uint8Array[] = [];
    let stderr = "";
    const args = createExiftoolArguments({ files: ["input.jpg"], format: "binary", tags: [name] }, { signal });
    const result = await createExiftoolCommand().execute({ command: "exiftool", args: args.args, argumentValues: args,
      fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { chunks.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.concat(chunks), Buffer.from(expected));
    assert.deepEqual(await readFuseFile(fs, "/input.jpg"), input);
  });
}

test("split ICC profiles are reassembled in sequence order and reject inconsistent chunks", () => {
  const payload = (index: number, count: number, bytes: Uint8Array) => Uint8Array.from([...new TextEncoder().encode("ICC_PROFILE\0"), index, count, ...bytes]);
  const first = app(226, payload(1, 2, profile.subarray(0, 100)));
  const second = app(226, payload(2, 2, profile.subarray(100)));
  const jpeg = (...parts: Uint8Array[]) => Uint8Array.from([255, 216, ...parts.flatMap(part => [...part]), 255, 217]);
  const tags = inspectJpeg(jpeg(second, first), { signal }).tags;
  assert.deepEqual(tags.find(tag => tag.name === "ICC_Profile")?.raw, profile);
  assert.equal(tags.find(tag => tag.name === "ProfileDescription")?.value, "sRGB IEC61966-2.1");
  assert.throws(() => inspectJpeg(jpeg(first), { signal }), /Incomplete JPEG ICC/);
  assert.throws(() => inspectJpeg(jpeg(first, first), { signal }), /Invalid JPEG ICC/);
  assert.throws(() => inspectJpeg(jpeg(app(226, payload(1, 1, profile.subarray(0, 140)))), { signal }), /Truncated ICC/);
});

test("metadata reads enforce budgets, cancellation, directory bounds and cycles", () => {
  for (const limit of ["maxDecodedBytes", "maxRetainedBytes", "maxWork"] as const) {
    assert.throws(() => inspectJpeg(gpsImage, { signal, [limit]: 64 }), /budget exceeded/);
  }
  const controller = new AbortController(); controller.abort(new Error("cancel metadata"));
  assert.throws(() => inspectJpeg(gpsImage, { signal: controller.signal }), /cancel metadata/);
  const cycle = gpsImage.slice(), view = new DataView(cycle.buffer);
  // GPS.jpg stores little-endian TIFF at byte 12; link IFD0 back to itself.
  const base = cycle.findIndex((byte, index) => byte === 73 && cycle[index + 1] === 73 && cycle[index + 2] === 42);
  const root = base + view.getUint32(base + 4, true), count = view.getUint16(root, true);
  view.setUint32(root + 2 + count * 12, root - base, true);
  assert.throws(() => inspectJpeg(cycle, { signal }), /Cyclic EXIF/);
  const truncated = gpsImage.slice(); new DataView(truncated.buffer).setUint32(base + 4, 0xffffffff, true);
  assert.throws(() => inspectJpeg(truncated, { signal }), /Invalid EXIF directory/);
});

test("text conversion keeps numeric GPS and EXIF available with -n and per-tag #", () => {
  const read = (...args: string[]) => evalSyncExiftool(undefined, [...args, "input.jpg"], () => gpsImage);
  assert.equal(read("-s3", "-ExposureProgram"), "Shutter speed priority AE\n");
  assert.equal(read("-s3", "-ExposureProgram#"), "4\n");
  assert.equal(read("-s3", "-GPSLatitude"), "54 deg 59' 22.80\" N\n");
  assert.equal(read("-s3", "-GPSLongitude"), "1 deg 54' 51.00\" W\n");
  assert.equal(read("-s3", "-GPSLatitudeRef"), "North\n");
  assert.equal(read("-n", "-s3", "-GPSLatitudeRef"), "N\n");
});
