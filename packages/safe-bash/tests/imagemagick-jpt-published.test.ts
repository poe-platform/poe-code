import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled ImageMagick refuses JPT without changing destinations", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  const sentinel = new TextEncoder().encode("SAVED");
  try {
    const png = await shell.exec("magick -size 1x1 xc:red in.png");
    assert.equal(png.exitCode, 0, png.stderr);
    assert.equal(png.stderr, "");
    assert.deepEqual([...(await readFuseFile(fs, "/in.png")).subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    await writeFuseFile(fs, "/out.jpt", sentinel);
    for (const output of ["out.jpt", "jpt:absent"]) {
      const result = await shell.exec(`magick in.png ${output}`);
      assert.equal(result.exitCode, 1, result.stderr);
      assert.equal(result.stdoutBytes.length, 0);
      assert.ok(result.stderr.includes("no encode delegate"), result.stderr);
      assert.ok(result.stderr.includes("JPT"), result.stderr);
      assert.deepEqual(await readFuseFile(fs, "/out.jpt"), sentinel);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["in.png", "out.jpt"]);
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});
