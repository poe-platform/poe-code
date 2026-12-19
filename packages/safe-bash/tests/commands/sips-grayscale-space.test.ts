import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeImage } from "@poe-code/image-ast/portable";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { sipsCommands } from "../../src/commands/sips/index.js";

it("reports 16-bit grayscale metadata through the pinned sips plugin", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = encodeImage({ width: 1, height: 1, channels: 1, format: "png",
    depth: "ushort", space: "b-w", density: 72, hasAlpha: false,
    data: new Uint8Array([48, 48, 48, 255]),
    data16: new Uint16Array([12345, 12345, 12345, 65535]),
  }, { format: "png" }).data;
  await writeFuseFile(fs, "/gray16.png", bytes);
  const shell = new Shell({ fs }).use(sipsCommands());
  try {
    assert.partialDeepStrictEqual(await shell.exec("sips -g space -g samplesPerPixel -g bitsPerSample /gray16.png"), {
      exitCode: 0, stderr: "",
      stdout: "/gray16.png\n  space: Gray\n  samplesPerPixel: 1\n  bitsPerSample: 16\n",
    });
  } finally {
    await shell.dispose();
  }
});
