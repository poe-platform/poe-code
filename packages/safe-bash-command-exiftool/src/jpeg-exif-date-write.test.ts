import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, editJpeg } from "./index.js";
import { editTiff } from "./tiff.js";
import { jpegFrameScan } from "../tests/fixtures.js";

const dates = [["ModifyDate", 0x0132], ["DateTimeOriginal", 0x9003], ["CreateDate", 0x9004]] as const;
const rootTags = new Map([
  [0x010f, "Camera maker"], [0x0110, "Camera model"], [0x0132, "2001:02:03 04:05:06"],
]);
const exifTags = new Map([
  [0x9003, "2002:03:04 05:06:07"], [0x9004, "2003:04:05 06:07:08"],
  [0x9011, "+01:30"], [0x9291, "007"], [0xa430, "Camera owner"], [0xa431, "001234"],
  [0xa433, "Lens maker"], [0xa434, "Lens model"], [0xa435, "000567"],
]);

function fixture(little: boolean): Uint8Array {
  const exifOffset = 8 + 6 + (rootTags.size + 1) * 12;
  const dataOffset = exifOffset + 6 + exifTags.size * 12;
  const bytes = new Uint8Array(dataOffset + [...rootTags.values(), ...exifTags.values()].reduce((sum, value) => sum + value.length + 1, 0));
  const view = new DataView(bytes.buffer);
  bytes.set(little ? [73, 73] : [77, 77]);
  view.setUint16(2, 42, little); view.setUint32(4, 8, little);
  let cursor = dataOffset;
  for (const [offset, tags] of [[8, rootTags], [exifOffset, exifTags]] as const) {
    view.setUint16(offset, tags.size + (offset === 8 ? 1 : 0), little);
    let entry = offset + 2;
    for (const [tag, value] of tags) {
      const text = new TextEncoder().encode(value + "\0");
      view.setUint16(entry, tag, little); view.setUint16(entry + 2, 2, little);
      view.setUint32(entry + 4, text.length, little);
      if (text.length <= 4) bytes.set(text, entry + 8);
      else { view.setUint32(entry + 8, cursor, little); bytes.set(text, cursor); cursor += text.length; }
      entry += 12;
    }
    if (offset === 8) {
      view.setUint16(entry, 0x8769, little); view.setUint16(entry + 2, 4, little);
      view.setUint32(entry + 4, 1, little); view.setUint32(entry + 8, exifOffset, little);
    }
  }
  const size = bytes.length + 8;
  return new Uint8Array([255, 216, 255, 225, size >>> 8, size & 255, 69, 120, 105, 102, 0, 0, ...bytes, ...jpegFrameScan]);
}

// Read TIFF ASCII bytes independently of the product's metadata reader.
function storedTags(bytes: Uint8Array): Map<number, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length), little = bytes[0] === 73;
  const pending = [view.getUint32(4, little)], tags = new Map<number, string>();
  while (pending.length) {
    const directory = pending.pop()!;
    const count = view.getUint16(directory, little);
    for (let index = 0; index < count; index++) {
      const entry = directory + 2 + index * 12, tag = view.getUint16(entry, little);
      if (tag === 0x8769) { pending.push(view.getUint32(entry + 8, little)); continue; }
      assert.equal(view.getUint16(entry + 2, little), 2);
      const length = view.getUint32(entry + 4, little);
      const start = length <= 4 ? entry + 8 : view.getUint32(entry + 8, little);
      assert.equal(bytes[start + length - 1], 0, "ASCII terminator");
      tags.set(tag, new TextDecoder().decode(bytes.subarray(start, start + length - 1)));
    }
  }
  return tags;
}

async function invoke(input: Uint8Array, args: readonly string[]): Promise<Uint8Array> {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/image.jpg", input);
    let stdout = "", stderr = "";
    const result = await createExiftoolCommand().execute({ command: "exiftool",
      args: [...args, "-overwrite_original", "image.jpg"], fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(stdout, "    1 image files updated\n");
    await assert.rejects(readFuseFile(fs, "/image.jpg_original"), { code: "ENOENT" });
    return await readFuseFile(fs, "/image.jpg");
  } finally { await fs.destroy(); }
}

// ExifTool 13.59 Exif.pm uses InverseDateTime($val, 0): wall-clock components,
// colon separators, and no timezone or fractional seconds in these EXIF fields.
for (const little of [true, false]) {
  for (const [name, tag] of dates) {
    for (const value of ["2024-02-29T12:34:56", "2024:02:29 12:34:56", "2024-02-29T12:34:56.007+01:30", "2024-02-29T12:34:56Z"]) {
      test(`${little ? "LE" : "BE"} ${name} stores canonical EXIF bytes from ${value}`, async () => {
        const input = fixture(little);
        const output = await invoke(input, [`-${name}=${value}`]);
        const expected = new Map([...rootTags, ...exifTags]);
        expected.set(tag, "2024:02:29 12:34:56");
        assert.deepEqual(storedTags(output.subarray(12)), expected);
        assert.deepEqual(output.subarray(12, 14), input.subarray(12, 14), "byte order");
        assert.deepEqual(output.slice(-jpegFrameScan.length), new Uint8Array(jpegFrameScan));
      });
    }
  }
}

test("raw EXIF assignments bypass date conversion through CLI and SDK", async () => {
  const input = fixture(true), value = "2024-02-29T12:34:56.007+01:30";
  const expected = new Map([...rootTags, ...exifTags]);
  for (const [, tag] of dates) expected.set(tag, value);
  for (const args of [
    ["-n", ...dates.map(([name]) => `-${name}=${value}`)],
    ["-api", "PrintConv=0", ...dates.map(([name]) => `-${name}=${value}`)],
    dates.map(([name]) => `-${name}#=${value}`),
  ]) assert.deepEqual(storedTags((await invoke(input, args)).subarray(12)), expected);
  const output = editJpeg(input, dates.map(([name]) => ({ name, value, numeric: true, operation: "set" })), { signal: new AbortController().signal });
  assert.deepEqual(storedTags(output.subarray(12)), expected);
});

test("TIFF SDK shares date conversion, DateTime alias, and date deletion", () => {
  const input = fixture(false).subarray(12, -jpegFrameScan.length);
  const options = { signal: new AbortController().signal };
  const output = editTiff(input, [{ name: "DateTime", value: "2024-02-29T12:34:56", operation: "set" }], options);
  const expected = new Map([...rootTags, ...exifTags]);
  expected.set(0x0132, "2024:02:29 12:34:56");
  assert.deepEqual(storedTags(output), expected);
  const removed = editTiff(output, [{ name: "DateTime", value: "", operation: "set" }], options);
  expected.delete(0x0132);
  assert.deepEqual(storedTags(removed), expected);
});
