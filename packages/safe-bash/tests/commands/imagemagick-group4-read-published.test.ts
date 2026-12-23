import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/index.js";
import { imagemagickCommands } from "../../src/commands/imagemagick/index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, generated from this independent 16x4 PBM.
// The rows are white, black and two asymmetric patterns; these are not TIFF bytes.
const pbm = Buffer.from("50340a313620340a0000ffffaa555aa5", "hex");
const group4 = Buffer.from("26a0b9a83723a23a23a23e47447412a497492f001001", "hex");
const pixels = Buffer.from([...pbm.subarray(8)].flatMap(byte =>
  Array.from({ length: 8 }, (_, bit) => byte & (128 >> bit) ? 0 : 255)));

test("published ImageMagick reads explicit standalone GROUP4 with supplied dimensions", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/in.pbm", pbm);
    await writeFuseFile(fs, "/in.group4", group4);
    for (const command of [
      "magick in.pbm -depth 8 gray:out.raw",
      "magick -size 16x4 GROUP4:in.group4 -depth 8 gray:out.raw",
    ]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), pixels);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.pbm")), pbm);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.group4")), group4);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("published GROUP4 rejects missing dimensions, empty input and resource limits without replacing output", async () => {
  const fs = createMemoryFuseFileSystem(), original = Buffer.from("KEEP");
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/in.group4", group4);
    await writeFuseFile(fs, "/empty.group4", new Uint8Array());
    await writeFuseFile(fs, "/out.raw", original);
    for (const [input, error] of [
      ["GROUP4:in.group4", "must specify image size"],
      ["-size 16x4 GROUP4:empty.group4", "StripOffsets"],
      ["-limit width 8 -size 16x4 GROUP4:in.group4", "exceeds limit"],
      ["-size 16x4 in.group4", "no decode delegate"],
    ]) {
      const result = await shell.exec(`magick ${input} -depth 8 gray:out.raw`);
      assert.equal(result.exitCode, 1, result.stderr);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(error!), result.stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), original);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.group4")), group4);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(),
      ["empty.group4", "in.group4", "out.raw"]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
