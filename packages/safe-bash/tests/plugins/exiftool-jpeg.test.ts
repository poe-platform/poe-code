import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { createExiftoolArguments, createExiftoolCommand, exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads JPEG GPS directories through the shell", async t => {
  // ExifTool 13.59 EXIF/GPS metadata and frame, with unrelated JPEG segments removed.
  const bytes = Buffer.from("/9j/4QC0RXhpZgAATU0AKgAAAAgAAwEPAAIAAAAHAAAAMgITAAMAAAABAAEAAIglAAQAAAABAAAAOgAAAABDYW1lcmEAAAAFAAAAAQAAAAQCAwAAAAEAAgAAAAJOAAAAAAIABQAAAAMAAAB8AAMAAgAAAAJFAAAAAAQABQAAAAMAAACUAAAAAAAAAAwAAAABAAAAHgAAAAEAAAAAAAAAAQAAACoAAAABAAAADwAAAAEAAAAAAAAAAf/AABEIAFAAeAMBIgACEQEDEQH/2Q==", "base64");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/photo.jpg", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("exiftool -j -n -Make -GPSLatitude -GPSLongitude /photo.jpg");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "/photo.jpg", Make: "Camera", GPSLatitude: 12.5, GPSLongitude: 42.25 }]);
  const encoding = await shell.exec("exiftool -s3 -EncodingProcess /photo.jpg && exiftool -s3 -n -EncodingProcess /photo.jpg");
  assert.equal(encoding.exitCode, 0, encoding.stderr);
  assert.equal(encoding.stdout, "Baseline DCT, Huffman coding\n0\n");
  assert.equal(encoding.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/photo.jpg"), new Uint8Array(bytes));
});

test("bundled exiftool -all= preserves Adobe color transforms and image bytes", async t => {
  const adobe = [255,238,0,14,65,100,111,98,101,0,100,0,0,0,0,2];
  const comment = [255,254,0,9,99,111,109,109,101,110,116];
  const image = [255,192,0,11,8,0,32,0,64,1,1,17,0,
    255,218,0,8,1,1,0,0,63,0,7,255,0,8,255,208,9,255,217];
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/photo.jpg", new Uint8Array([255,216,...adobe,...comment,...image]));
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("exiftool -all= -overwrite_original /photo.jpg");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "    1 image files updated\n");
  assert.equal(result.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/photo.jpg"), new Uint8Array([255,216,...adobe,...image]));
});


test("bundled exiftool SDK mixes numeric and label JPEG assignments", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/photo.jpg", new Uint8Array([255,216,255,217]));
  const signal = new AbortController().signal;
  const carrier = createExiftoolArguments({ files: ["photo.jpg"], assignments: [
    { name: "Orientation#", operation: "set", value: "6" },
    { name: "ResolutionUnit", operation: "set", value: "inches" },
  ] }, { signal });
  let stderr = "";
  const result = await createExiftoolCommand().execute({ command: "exiftool", args: carrier.args, argumentValues: carrier,
    signal, fs, cwd: "/", env: {}, stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const read = await shell.exec("exiftool -n -s3 -Orientation -ResolutionUnit /photo.jpg");
  assert.equal(read.exitCode, 0, read.stderr);
  assert.equal(read.stdout, "6\n2\n");
});

test("bundled exiftool rejects Description edits without changing ImageDescription or image bytes", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/photo.jpg", new Uint8Array([255,216,
    255,192,0,11,8,0,32,0,64,1,1,17,0,
    255,218,0,8,1,1,0,0,63,0,7,255,0,8,255,208,9,255,217]));
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const setup = await shell.exec("exiftool -overwrite_original -ImageDescription=Original /photo.jpg");
  assert.equal(setup.exitCode, 0, setup.stderr);
  const original = await readFuseFile(fs, "/photo.jpg");
  const result = await shell.exec("exiftool -overwrite_original -Description=New /photo.jpg");
  assert.equal(result.exitCode, 1, result.stderr);
  assert.ok(result.stderr.includes("Tag write not yet supported: Description"), result.stderr);
  assert.deepEqual(await readFuseFile(fs, "/photo.jpg"), original);
  const read = await shell.exec("exiftool -j -Description -ImageDescription /photo.jpg");
  assert.equal(read.exitCode, 0, read.stderr);
  assert.deepEqual(JSON.parse(read.stdout), [{ SourceFile: "/photo.jpg", ImageDescription: "Original" }]);
});

test("bundled exiftool displays half-second exposures as decimal seconds", async t => {
  // Big-endian EXIF ExposureTime = 1/2, independent of the metadata writer.
  const bytes = Buffer.from("ffd8ffe1003c4578696600004d4d002a00000008000187690004000000010000001a000000000001829a0005000000010000002c000000000000000100000002ffd9", "hex");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/photo.jpg", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("exiftool -s3 -ExposureTime /photo.jpg && exiftool -s3 -ExposureTime# /photo.jpg");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "0.5\n0.5\n");
});


test("bundled exiftool normalizes EXIF date assignments and preserves raw writes", async t => {
  const original = new Uint8Array([255,216,255,217]);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/photo.jpg", original);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("exiftool -ModifyDate=2024-02-29T12:34:56 -CreateDate=2024-02-29T12:34:56 -DateTimeOriginal=2024-02-29T12:34:56 /photo.jpg");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "    1 image files updated\n");
  const stored = new TextDecoder().decode(await readFuseFile(fs, "/photo.jpg"));
  assert.equal(stored.split("2024:02:29 12:34:56\0").length - 1, 3);
  assert.equal(stored.includes("2024-02-29"), false);
  assert.deepEqual(await readFuseFile(fs, "/photo.jpg_original"), original);
  const raw = await shell.exec("exiftool -overwrite_original -DateTimeOriginal#=2024-02-29T12:34:56 /photo.jpg");
  assert.equal(raw.exitCode, 0, raw.stderr);
  assert.equal(raw.stderr, "");
  assert.ok(new TextDecoder().decode(await readFuseFile(fs, "/photo.jpg")).includes("2024-02-29T12:34:56\0"));
});
