import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";
import { streamCommands } from "../src/commands/streams.js";

test("bundled magick preserves BZip MIFF frames and 16-bit RGBA through a binary pipe", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  shell.register(streamCommands().find(command => command.name === "cat")!);
  const pixels = Buffer.alloc(2 * 2 * 2 * 4 * 2);
  for (let i = 0; i < pixels.length / 2; i++) pixels.writeUInt16BE((i * 7919) % 65536, i * 2);
  try {
    await writeFuseFile(fs, "/input.rgba", pixels);
    for (const command of [
      "magick -size 2x2 -depth 16 -endian MSB rgba:/input.rgba -compress None /input.miff",
      "magick /input.miff -compress BZip miff:- | cat > /output.miff",
      "magick /output.miff -depth 16 -endian MSB rgba:/output.rgba"
    ]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
    }
    const encoded = Buffer.from(await readFuseFile(fs, "/output.miff"));
    assert.equal(encoded.toString("latin1").match(/compression=BZip\b/g)?.length, 2);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/output.rgba")), pixels);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
