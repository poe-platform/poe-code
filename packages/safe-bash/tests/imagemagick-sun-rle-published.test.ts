import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";
import fixtures from "../../safe-bash-command-imagemagick-wasm/src/fixtures/sun-rle-padding.json" with { type: "json" };

test("bundled magick decodes every padded grayscale Sun Raster row", async () => {
  const fixture = fixtures.find(fixture => fixture.name === "gray8-width1-rle");
  assert.ok(fixture);
  const input = Buffer.from(fixture.input, "base64");
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/in.ras", input);
    const result = await shell.exec("magick in.ras -depth 8 rgba:out.rgba");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/out.rgba")).toString("hex"), fixture.rgba);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.ras")), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
