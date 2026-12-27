import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled magick records the complete DPX file size", async () => {
  const input = Buffer.concat([Buffer.from("P6\n3 3\n255\n"), Buffer.from(Array.from({ length: 27 }, (_, i) => i * 9))]);
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/in.ppm", input);
    for (const endian of ["MSB", "LSB"]) {
      assert.partialDeepStrictEqual(await shell.exec(`magick in.ppm -depth 16 -endian ${endian} out.dpx`),
        { exitCode: 0, stdout: "", stderr: "" });
      const output = Buffer.from(await readFuseFile(fs, "/out.dpx"));
      const header = new DataView(output.buffer, output.byteOffset, output.byteLength);
      assert.equal(header.getUint32(772, endian === "LSB"), 3);
      assert.equal(header.getUint32(776, endian === "LSB"), 3);
      assert.equal(header.getUint32(16, endian === "LSB"), output.length);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.ppm")), input);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
