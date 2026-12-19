import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolArguments, createExiftoolCommand, editJpeg, evalSyncExiftool, inspectJpeg } from "./index.js";
import { jpegFrameScan } from "../tests/fixtures.js";

const signal = new AbortController().signal;
// TIFF 6.0: two 2-byte grayscale strips, an opaque private field, and Copyright.
// Expectations follow ExifTool 13.59 Exif.pm's Copyright RawConv/PrintConvInv.
function fixture(little: boolean, copyright: string): Uint8Array {
  const text = new TextEncoder().encode(copyright);
  const bytes = new Uint8Array(178 + text.length), view = new DataView(bytes.buffer);
  bytes.set(little ? [73, 73] : [77, 77]);
  view.setUint16(2, 42, little); view.setUint32(4, 8, little);
  const entries = [
    [256, 4, 1, 2], [257, 4, 1, 2], [258, 3, 1, 8], [259, 3, 1, 1],
    [262, 3, 1, 1], [273, 4, 2, 150], [277, 3, 1, 1], [278, 4, 1, 1],
    [279, 4, 2, 158], [0x8298, 2, text.length, 178], [65000, 7, 11, 166],
  ];
  view.setUint16(8, entries.length, little);
  for (const [index, [id, type, count, value]] of entries.entries()) {
    const offset = 10 + index * 12;
    view.setUint16(offset, id!, little); view.setUint16(offset + 2, type!, little);
    view.setUint32(offset + 4, count!, little);
    if (type === 3) view.setUint16(offset + 8, value!, little);
    else if (id === 0x8298 && text.length <= 4) bytes.set(text, offset + 8);
    else view.setUint32(offset + 8, value!, little);
  }
  bytes.set([0, 37, 74, 111], 146);
  for (const [offset, value] of [[150, 146], [154, 148], [158, 2], [162, 2]]) view.setUint32(offset!, value!, little);
  bytes.set(new TextEncoder().encode("opaque-data"), 166);
  bytes.set(text, 178);
  return bytes;
}

function entries(bytes: Uint8Array): Map<number, Uint8Array> {
  const little = bytes[0] === 73, view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const offset = view.getUint32(4, little), count = view.getUint16(offset, little);
  const result = new Map<number, Uint8Array>();
  for (let index = 0; index < count; index++) {
    const start = offset + 2 + index * 12;
    result.set(view.getUint16(start, little), bytes.subarray(start, start + 12));
  }
  return result;
}

function storedCopyright(bytes: Uint8Array): string {
  const entry = entries(bytes).get(0x8298)!;
  const view = new DataView(entry.buffer, entry.byteOffset, entry.length), little = bytes[0] === 73;
  assert.equal(view.getUint16(2, little), 2);
  const count = view.getUint32(4, little), start = view.getUint32(8, little);
  return new TextDecoder().decode(count <= 4 ? entry.subarray(8, 8 + count) : bytes.subarray(start, start + count));
}

async function invoke(fs: ReturnType<typeof createMemoryFuseFileSystem>, args: readonly string[]) {
  let stdout = "", stderr = "";
  const result = await createExiftoolCommand().execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  return stdout;
}

for (const little of [true, false]) {
  for (const [name, stored, displayed] of [
    ["both", "Photographer\0Editor\0", "Photographer\nEditor"],
    ["photographer", "Photographer\0", "Photographer"],
    ["editor", " \0Editor\0", "\nEditor"],
    ["inline", "P\0E\0", "P\nE"],
    ["literal newline", "Photographer\n\0", "Photographer\n"],
    ["padding", "Photographer  \0Editor  \0ignored", "Photographer\nEditor"],
  ]) {
    test(`${little ? "LE" : "BE"} Copyright reads ${name}`, async () => {
      const fs = createMemoryFuseFileSystem(), input = fixture(little, stored!);
      await writeFuseFile(fs, "/image.tif", input);
      for (const flags of [[], ["-n"]]) {
        const output = await invoke(fs, [...flags, "-j", "-Copyright", "image.tif"]);
        assert.deepEqual(JSON.parse(output), [{ SourceFile: "image.tif", Copyright: displayed }]);
      }
      assert.deepEqual(await readFuseFile(fs, "/image.tif"), input);
    });
  }
  for (const [name, value, stored, displayed] of [
    ["both", "New photographer\nNew editor", "New photographer\0New editor\0", "New photographer\nNew editor"],
    ["photographer", "New photographer", "New photographer\0", "New photographer"],
    ["editor", "\nNew editor", " \0New editor\0", "\nNew editor"],
    ["inline", "P\nE", "P\0E\0", "P\nE"],
    ["CRLF", "Photographer \t\r\n Editor", "Photographer\0Editor\0", "Photographer\nEditor"],
    ["empty editor", "Photographer \t\n", "Photographer\0", "Photographer"],
  ]) {
    test(`${little ? "LE" : "BE"} Copyright writes ${name} and preserves backup, opaque fields and strips`, async () => {
      const fs = createMemoryFuseFileSystem(), input = fixture(little, "Old photographer\0Old editor\0");
      await writeFuseFile(fs, "/image.tif", input);
      await invoke(fs, ["-Copyright=" + value, "image.tif"]);
      const edited = await readFuseFile(fs, "/image.tif");
      assert.equal(storedCopyright(edited), stored);
      assert.deepEqual(JSON.parse(await invoke(fs, ["-j", "-Copyright", "image.tif"])), [{ SourceFile: "image.tif", Copyright: displayed }]);
      assert.deepEqual(await readFuseFile(fs, "/image.tif_original"), input);
      const editedEntries = entries(edited);
      for (const [id, entry] of entries(input)) if (id !== 0x8298) assert.deepEqual(editedEntries.get(id), entry);
      assert.deepEqual(edited.subarray(8, input.length), input.subarray(8));
    });
  }
}

test("Copyright raw writes preserve literal newlines for all PrintConv bypasses and SDK", async () => {
  const value = "Photographer\nEditor";
  const sdk = createExiftoolArguments({ files: ["image.tif"], numeric: true,
    assignments: [{ name: "Copyright", value, operation: "set" }] }, { signal });
  const perTag = createExiftoolArguments({ files: ["image.tif"], assignments: [{ name: "Copyright", value, operation: "set", numeric: true }] }, { signal });
  for (const args of [["-n", "-Copyright=" + value], ["-Copyright#=" + value], ["-api", "PrintConv=0", "-Copyright=" + value], sdk.args.slice(0, -1), perTag.args.slice(0, -1)]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/image.tif", fixture(true, "Old\0"));
    await invoke(fs, [...args, "image.tif"]);
    assert.equal(storedCopyright(await readFuseFile(fs, "/image.tif")), value + "\0");
  }
});

test("JPEG uses the shared Copyright reader and writer", () => {
  const tiff = fixture(false, "Photographer\0Editor\0"), size = tiff.length + 8;
  const input = new Uint8Array([255, 216, 255, 225, size >>> 8, size & 255, 69, 120, 105, 102, 0, 0, ...tiff, ...jpegFrameScan]);
  assert.equal(JSON.parse(evalSyncExiftool(input, ["-j", "-Copyright", "-"])!)[0].Copyright, "Photographer\nEditor");
  const edited = editJpeg(input, [{ name: "Copyright", operation: "set", value: "New photographer\nNew editor" }], { signal });
  assert.equal(storedCopyright(edited.subarray(12)), "New photographer\0New editor\0");
  assert.equal(inspectJpeg(edited, { signal }).tags.find(tag => tag.name === "Copyright")?.value, "New photographer\nNew editor");
  assert.deepEqual(edited.slice(-jpegFrameScan.length), new Uint8Array(jpegFrameScan));
});
