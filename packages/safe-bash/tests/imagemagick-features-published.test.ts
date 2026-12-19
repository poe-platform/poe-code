import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/portable.js";

test("bundled ImageMagick reports texture features and preserves output on invalid distances", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands({ limits: { maxInputBytes: 65536 } }));
  try {
    await writeFuseFile(fs, "/in.ppm", Uint8Array.from([
      ...new TextEncoder().encode("P6\n2 2\n255\n"), 10, 20, 30, 60, 70, 80, 150, 160, 170, 200, 210, 220,
    ]));
    for (const command of ["identify -features 1 -verbose /in.ppm", "magick /in.ppm -features 1 -verbose info:"]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.ok(result.stdout.includes("Channel features (horizontal, vertical, left and right diagonals, average):"));
      assert.ok(result.stdout.includes("      Contrast:\n        1, 4, 6, 14, 6.25\n"), result.stdout);
      assert.ok(result.stdout.includes("      Maximum Correlation Coefficient:"));
    }
    await writeFuseFile(fs, "/out.png", Uint8Array.of(42));
    const invalid = await shell.exec("magick /in.ppm -features -1 /out.png");
    assert.notEqual(invalid.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/out.png"), Uint8Array.of(42));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
