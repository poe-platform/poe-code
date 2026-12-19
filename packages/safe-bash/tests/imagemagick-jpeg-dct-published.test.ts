import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled ImageMagick chooses JPEG DCT by effective quality and restores it after +define", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  const pixels = new Uint8Array(8 * 8 * 3);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    pixels.set([(x * 29 + y * 17) % 256, (x * 13 + y * 31) % 256, (x * 47 + y * 7) % 256], (y * 8 + x) * 3);
  }
  try {
    await writeFuseFile(fs, "/grid.ppm", Buffer.concat([Buffer.from("P6\n8 8\n255\n"), pixels]));
    for (const quality of [90, 91, 92, 95, 100]) {
      const result = await shell.exec(`magick /grid.ppm -quality ${quality} -strip -write /default.jpg -define jpeg:dct-method=integer -write /integer.jpg -define jpeg:dct-method=float -write /float.jpg -define jpeg:dct-method=fastest -write /fastest.jpg +define jpeg:dct-method -write /reset.jpg jpeg:-`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const hashes = await Promise.all(["default", "integer", "float", "fastest", "reset"].map(async name =>
        createHash("sha256").update(await readFuseFile(fs, `/${name}.jpg`)).digest("hex")
      ));
      const [defaultHash, integer, float, fastest, reset] = hashes;
      const expected = quality <= 90 ? fastest : integer;
      assert.notEqual(integer, fastest, `quality ${quality} distinguishes integer and fast transforms`);
      assert.notEqual(float, fastest, `quality ${quality} preserves the float override`);
      assert.equal(defaultHash, expected, `quality ${quality} default`);
      assert.equal(reset, expected, `quality ${quality} after removing the override`);
      assert.equal(createHash("sha256").update(result.stdoutBytes).digest("hex"), expected, `quality ${quality} stdout`);
      // Recorded ImageMagick 7.1.2-37 Q8 output, decoded to RGBA with Sharp 0.34.5.
      const reference = quality === 90 ? "20e021497a219a12f54f5e5976a363c6b6cc7448abd1fb59e2bc7b50288bf4c2"
        : quality === 100 ? "cd7eba5f27e9c554230889b17b3f8bedcc486dcfbd5683b37a0481ee1d56b250" : undefined;
      if (reference) {
        const decoded = await shell.exec("magick /default.jpg -depth 8 rgba:-");
        assert.equal(decoded.exitCode, 0, decoded.stderr);
        assert.equal(createHash("sha256").update(decoded.stdoutBytes).digest("hex"), reference);
      }
      if (quality === 90) {
        // Inherited quality 90 must choose fast DCT instead of the fresh default at 92.
        const inherited = await shell.exec("magick /default.jpg -write /inherited.jpg -define jpeg:dct-method=fastest /explicit.jpg");
        assert.equal(inherited.exitCode, 0, inherited.stderr);
        assert.deepEqual(await readFuseFile(fs, "/inherited.jpg"), await readFuseFile(fs, "/explicit.jpg"));
      }
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
