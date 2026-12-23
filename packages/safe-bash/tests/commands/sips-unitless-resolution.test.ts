import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeImage, readImageMetadata } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/index.js";
import { sipsCommands } from "../../src/commands/sips/index.js";

it("defaults unitless PNG resolution through the published sips plugin", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/photo.png", encodeImage({
    width: 1, height: 1, channels: 3, data: Uint8Array.of(255, 0, 0, 255),
    format: "png", depth: "uchar", space: "srgb", density: 72, hasAlpha: false,
    resolution: { x: 30, y: 70, unit: "unknown" }
  }, { format: "png" }).data);
  const shell = new Shell({ fs }).use(sipsCommands());
  try {
    const result = await shell.exec("sips -s dpiWidth 96.5 /photo.png");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(readImageMetadata(await readFuseFile(fs, "/photo.png")).resolution,
      { x: 3799, y: 2835, unit: "meter" });
  } finally {
    await shell.dispose();
  }
});
