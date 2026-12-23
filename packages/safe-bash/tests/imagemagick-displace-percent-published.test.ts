import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: 25% of the map's half-width is 0.375 pixels.
test("bundled composite scales percentage displacement on a one-row ramp", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/ramp.ppm", Buffer.from("50360a3420310a3235350a000000404040808080c0c0c0", "hex"));
    await writeFuseFile(fs, "/white.ppm", Buffer.from("50360a3420310a3235350affffffffffffffffffffffff", "hex"));
    for (const geometry of ["25%", "25x0%", "0.375x0"]) {
      const result = await shell.exec(`composite -displace ${geometry} /white.ppm /ramp.ppm -depth 8 rgba:/out.raw`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/out.raw")).toString("hex"), "181818ff585858ff989898ffc0c0c0ff");
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
