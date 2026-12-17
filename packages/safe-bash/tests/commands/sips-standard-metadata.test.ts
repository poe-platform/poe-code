import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeImage, readImageMetadata } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { sipsCommands } from "../../src/commands/sips/index.js";

it("edits standard metadata through the pinned sips plugin and rejects read-only fields", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = encodeImage({
    width: 1, height: 1, channels: 3, data: Uint8Array.of(255, 0, 0, 255),
    format: "jpeg", depth: "uchar", space: "srgb", density: 72, hasAlpha: false
  }, { format: "jpeg" }).data;
  await writeFuseFile(fs, "/photo.jpg", bytes);
  const shell = new Shell({ fs }).use(sipsCommands());
  try {
    assert.partialDeepStrictEqual(await shell.exec("sips -s artist Camera -s dpiWidth 300 -s dpiHeight 150 /photo.jpg"), {
      exitCode: 0, stderr: "", stdout: "/photo.jpg\n  /photo.jpg\n"
    });
    const output = await readFuseFile(fs, "/photo.jpg"), metadata = readImageMetadata(output);
    assert.deepEqual(metadata.resolution, { x: 300, y: 150, unit: "inch" });
    assert.ok(new TextDecoder().decode(metadata.exif).includes("Camera"));
    assert.notEqual((await shell.exec("sips -s pixelWidth 999 /photo.jpg")).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/photo.jpg"), output);
  } finally {
    await shell.dispose();
  }
});
