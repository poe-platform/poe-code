import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool writes SensitivityType labels and raw numbers as EXIF SHORT", async t => {
  // Little-endian EXIF: Orientation=1 in IFD0, SensitivityType=0 in ExifIFD.
  const metadata = Buffer.from("ffd8ffe1004045786966000049492a0008000000020012010300010000000100000069870400010000002600000000000000010030880300010000000000000000000000", "hex");
  const image = new Uint8Array([255, 192, 0, 11, 8, 0, 9, 0, 17, 1, 1, 17, 0, 255, 217]);
  const input = new Uint8Array([...metadata, ...image]);
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const assignment of ['-SensitivityType="ISO Speed"', "-n -SensitivityType=3", "-SensitivityType#=3"]) {
    await writeFuseFile(fs, "/image.jpg", input);
    const result = await shell.exec(`exiftool ${assignment} -overwrite_original /image.jpg`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const output = await readFuseFile(fs, "/image.jpg");
    const view = new DataView(output.buffer, output.byteOffset + 12);
    const root = view.getUint32(4, true);
    assert.equal(view.getUint16(root + 2, true), 0x0112);
    assert.equal(view.getUint16(root + 10, true), 1, "Orientation remains unchanged");
    assert.equal(view.getUint16(root + 14, true), 0x8769);
    const exif = view.getUint32(root + 22, true);
    assert.equal(view.getUint16(exif, true), 1);
    assert.equal(view.getUint16(exif + 2, true), 0x8830);
    assert.equal(view.getUint16(exif + 4, true), 3, "SHORT type");
    assert.equal(view.getUint32(exif + 6, true), 1, "one value");
    assert.equal(view.getUint16(exif + 10, true), 3, "ISO Speed");
    const end = 4 + new DataView(output.buffer, output.byteOffset).getUint16(4);
    assert.deepEqual(output.slice(end), image, "image bytes remain unchanged");
  }
});
