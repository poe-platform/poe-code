import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled magick writes high-aligned gray12 DPX samples", async () => {
  const input = Buffer.concat([
    Buffer.from("P5\n6 1\n4095\n"),
    Buffer.from("00000fff07ff0001001105b8", "hex"),
  ]);
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/in.pgm", input);
    assert.partialDeepStrictEqual(await shell.exec("magick in.pgm -set colorspace RGB -depth 12 -endian MSB out.dpx"),
      { exitCode: 0, stdout: "", stderr: "" });
    const output = Buffer.from(await readFuseFile(fs, "/out.dpx"));
    assert.equal(output.toString("ascii", 0, 4), "SDPX");
    assert.equal(output.readUInt32BE(772), 6);
    assert.equal(output.readUInt32BE(776), 1);
    assert.equal(output[800], 6);
    assert.equal(output[803], 12);
    assert.equal(output.readUInt16BE(804), 1);
    const offset = output.readUInt32BE(808);
    assert.deepEqual(output.subarray(offset, offset + 12), Buffer.from("0000fff07ff0001001105b80", "hex"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.pgm")), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
