import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";
import fixture from "../fixtures/exiftool-jpeg-writes.json" with { type: "json" };

const input = new Uint8Array(Buffer.from(fixture.input, "hex"));

for (const { args, tags } of fixture.cases) {
  test(`bundled exiftool writes JPEG ${args[0]} while preserving image data and backup`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/image.jpg", input);
    const shell = new Shell({ fs }).use(exiftoolCommands());
    t.after(() => shell.dispose());
    const result = await shell.exec(`exiftool ${args.join(" ")}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "    1 image files updated\n");
    assert.equal(result.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/image.jpg_original"), input);
    const written = await readFuseFile(fs, "/image.jpg");
    const scan = Buffer.from(input).indexOf(Buffer.from([0xff, 0xda]));
    const writtenScan = Buffer.from(written).indexOf(Buffer.from([0xff, 0xda]));
    assert.ok(scan >= 0 && writtenScan >= 0);
    assert.deepEqual(written.subarray(writtenScan), input.subarray(scan));
    const read = await shell.exec("exiftool -n -j -ISO -ExposureTime -FNumber -FocalLength -DateTimeOriginal -Artist image.jpg");
    assert.equal(read.exitCode, 0, read.stderr);
    assert.equal(read.stderr, "");
    const [actual] = JSON.parse(read.stdout);
    // Native ExifTool prints rationals to fewer decimal places.
    assert.ok(Math.abs(actual.ExposureTime - tags.ExposureTime) < 1e-10);
    assert.deepEqual({ ...actual, ExposureTime: tags.ExposureTime }, { SourceFile: "image.jpg", ...tags });
  });
}

test("bundled JPEG writes enforce resource limits before changing the image", async t => {
  for (const limits of [
    { maxInputBytes: input.length - 1 },
    { maxWork: 1 },
    { maxRetainedBytes: 1 },
    { maxOutputBytes: 1 },
  ]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/image.jpg", input);
    const shell = new Shell({ fs }).use(exiftoolCommands({ limits }));
    t.after(() => shell.dispose());
    const result = await shell.exec("exiftool -ISO=200 image.jpg");
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/image.jpg"), input);
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
  }
});
