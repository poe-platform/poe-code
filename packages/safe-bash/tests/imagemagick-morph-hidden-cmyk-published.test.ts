import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled ImageMagick retains transparent CMYK inks in unchanged-size morph frames", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  const fixtures = [
    "aWQ9SW1hZ2VNYWdpY2sgdmVyc2lvbj0xLjAKY2xhc3M9RGlyZWN0Q2xhc3MgY29sb3JzPTAgbWF0dGU9VHJ1ZQpjb2x1bW5zPTEgcm93cz0xIGRlcHRoPTgKY29sb3JzcGFjZT1DTVlLIGNvbXByZXNzaW9uPU5vbmUKDAo6GshkKFAA",
    "aWQ9SW1hZ2VNYWdpY2sgdmVyc2lvbj0xLjAKY2xhc3M9RGlyZWN0Q2xhc3MgY29sb3JzPTAgbWF0dGU9VHJ1ZQpjb2x1bW5zPTEgcm93cz0xIGRlcHRoPTgKY29sb3JzcGFjZT1DTVlLIGNvbXByZXNzaW9uPU5vbmUKDAo6Gjeb16//"
  ];
  try {
    for (const [i, fixture] of fixtures.entries()) await writeFuseFile(fs, `/${i}.miff`, Buffer.from(fixture, "base64"));
    for (const [filter, midpoint] of [["", [128, 128, 128, 128, 128]], ["-filter Point", [28, 78, 108, 88, 128]]] as const) {
      const result = await shell.exec(`convert /0.miff /1.miff ${filter} -morph 1 -depth 8 miff:/out`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const decoded = await shell.exec("magick miff:/out -depth 8 cmyka:/pixels");
      assert.equal(decoded.exitCode, 0, decoded.stderr);
      assert.equal(decoded.stderr, "");
      assert.deepEqual([...await readFuseFile(fs, "/pixels")], [200, 100, 40, 80, 0, ...midpoint, 55, 155, 215, 175, 255]);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
