import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled ImageMagick preserves IPLab byte order through shell output", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/in.gray", Buffer.from([0, 0, 255, 255]));
    for (const endian of ["MSB", "LSB"]) {
      const result = await shell.exec(
        "magick -size 2x1 -depth 16 -endian MSB gray:in.gray " +
        `-define quantum:format=floating-point -depth 64 -endian ${endian} ` +
        (endian === "MSB" ? "ipl:- > out.ipl" : "ipl:out.ipl"),
        { signal: AbortSignal.timeout(8000) },
      );
      assert.deepEqual({ exitCode: result.exitCode, stderr: result.stderr }, { exitCode: 0, stderr: "" });
      const output = Buffer.from(await readFuseFile(fs, "/out.ipl"));
      assert.equal(output.toString("ascii", 0, 4), endian === "MSB" ? "mmmm" : "iiii");
      const little = endian === "LSB";
      assert.deepEqual([20, 24, 28, 32, 36, 40].map(offset =>
        little ? output.readUInt32LE(offset) : output.readUInt32BE(offset)), [2, 1, 3, 1, 1, 10]);
      // Decode the declared float64 planes independently of ImageMagick.
      assert.deepEqual(Array.from({ length: 6 }, (_, index) => little
        ? output.readDoubleLE(44 + index * 8) : output.readDoubleBE(44 + index * 8)), [0, 1, 0, 1, 0, 1]);
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});
