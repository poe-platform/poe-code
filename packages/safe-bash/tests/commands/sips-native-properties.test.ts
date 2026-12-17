import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { sipsCommands } from "../../src/commands/sips/index.js";

it("inspects native metadata through the pinned sips plugin", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = encodeImage({
    width: 1, height: 1, channels: 3, data: Uint8Array.of(255, 0, 0, 255),
    format: "png", depth: "uchar", space: "srgb", density: 72, hasAlpha: false,
    properties: { Software: "Image editor", Description: "Native description" },
    resolution: { x: 10000, y: 5000, unit: "meter" }
  }, { format: "png" }).data;
  await writeFuseFile(fs, "/photo.png", bytes);
  const shell = new Shell({ fs }).use(sipsCommands());
  try {
    assert.partialDeepStrictEqual(await shell.exec("sips -g software -g description -g dpiWidth -g dpiHeight -g pixelWidth /photo.png"), {
      exitCode: 0, stderr: "",
      stdout: "/photo.png\n  software: Image editor\n  description: Native description\n  dpiWidth: 254.000\n  dpiHeight: 127.000\n  pixelWidth: 1\n"
    });
    assert.deepEqual(await readFuseFile(fs, "/photo.png"), bytes);
  } finally {
    await shell.dispose();
  }
});
