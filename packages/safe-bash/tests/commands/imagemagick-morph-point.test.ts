import assert from "node:assert/strict";
import { it } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { imagemagickCommands } from "../../src/commands/imagemagick/index.js";

it("resamples transparent Point morph inputs without changing endpoints", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(imagemagickCommands());
  try {
    const fixtures = [
      "aWQ9SW1hZ2VNYWdpY2sgdmVyc2lvbj0xLjAKY2xhc3M9RGlyZWN0Q2xhc3MgY29sb3JzPTAgbWF0dGU9VHJ1ZQpjb2x1bW5zPTEgcm93cz0xIGRlcHRoPTgKY29sb3JzcGFjZT1zUkdCIGNvbXByZXNzaW9uPU5vbmUKDAo6GshkKAA=",
      "aWQ9SW1hZ2VNYWdpY2sgdmVyc2lvbj0xLjAKY2xhc3M9RGlyZWN0Q2xhc3MgY29sb3JzPTAgbWF0dGU9VHJ1ZQpjb2x1bW5zPTEgcm93cz0xIGRlcHRoPTgKY29sb3JzcGFjZT1zUkdCIGNvbXByZXNzaW9uPU5vbmUKDAo6Gjeb1/8=",
    ];
    for (const [index, fixture] of fixtures.entries()) {
      await writeFuseFile(fs, `/${index}.miff`, Buffer.from(fixture, "base64"));
    }
    const result = await shell.exec("magick /0.miff /1.miff -filter Point -morph 1 -depth 8 rgba:/out");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual([...await readFuseFile(fs, "/out")], [200, 100, 40, 0, 28, 78, 108, 128, 55, 155, 215, 255]);
  } finally {
    await shell.dispose();
  }
});
