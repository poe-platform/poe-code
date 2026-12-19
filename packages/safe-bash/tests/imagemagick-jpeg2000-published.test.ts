import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled ImageMagick refuses unavailable JPEG 2000 output and preserves destinations", async () => {
  const input = readFileSync(new URL("./fixtures/imagemagick-picon.png", import.meta.url));
  const sentinel = new TextEncoder().encode("SAVED");
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/in.png", input);
    await writeFuseFile(fs, "/out.jp2", sentinel);
    await writeFuseFile(fs, "/out", sentinel);
    for (const output of ["out.jp2", "J2K:out", "jpm:absent"]) {
      const result = await shell.exec(`magick in.png ${output}`);
      assert.equal(result.exitCode, 1, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stdoutBytes.length, 0);
      assert.ok(result.stderr.includes("no encode delegate"), result.stderr);
      assert.deepEqual(await readFuseFile(fs, "/out.jp2"), sentinel);
      assert.deepEqual(await readFuseFile(fs, "/out"), sentinel);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["in.png", "out", "out.jp2"]);
    }
    const result = await shell.exec("magick in.png png:out.jp2");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    assert.deepEqual([...(await readFuseFile(fs, "/out.jp2")).subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.deepEqual(await readFuseFile(fs, "/in.png"), new Uint8Array(input));
  } finally { await shell.dispose(); await fs.destroy(); }
});
