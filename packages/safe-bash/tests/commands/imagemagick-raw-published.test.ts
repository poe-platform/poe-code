import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { imagemagickCommands } from "../../src/commands/imagemagick/index.js";

test("published imagemagick decodes high-depth raw samples and YUV partitions", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(imagemagickCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/in.rgba", Buffer.from("000000004000000080000000ffffffff", "hex"));
  await writeFuseFile(fs, "/in.rgb", Buffer.alloc(24, 255));
  await writeFuseFile(fs, "/planes.Y", Buffer.from("4c961dff00975b5a", "hex"));
  await writeFuseFile(fs, "/planes.U", Buffer.from("6a2bca8a", "hex"));
  await writeFuseFile(fs, "/planes.V", Buffer.from("bf6faf8d", "hex"));
  for (const [command, hex] of [
    ["magick -size 1x1 -depth 32 -endian MSB /in.rgba -depth 8 rgba:/out", "004080ff"],
    ["magick -size 1x1 -depth 64 /in.rgb -depth 8 rgba:/out", "000000ff"],
    ["magick -size 4x2 -depth 8 -sampling-factor 1x2 -interlace partition /planes.yuv -colorspace sRGB +interlace rgba:/out", "a52626ff7fbf00ff6000a1fffff2ffff590000ff80c001ff9e1fdfff6d4d6dff"],
  ]) {
    const result = await shell.exec(command!);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), hex);
  }
});
