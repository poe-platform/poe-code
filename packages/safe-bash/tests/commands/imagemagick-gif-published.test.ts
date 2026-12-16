import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { imagemagickCommands } from "../../src/commands/imagemagick/index.js";

test("published imagemagick uses the first solid frame for GIF screen backgrounds", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(imagemagickCommands());
  t.after(() => shell.dispose());
  for (const [options, rgb] of [
    ["", [255, 0, 0]],
    ["-background black", [255, 0, 0]],
    ["-background red -reverse", [0, 0, 255]],
  ] as const) {
    const result = await shell.exec(
      `magick -size 2x2 xc:red xc:blue ${options} -loop 4 /out.gif`
    );
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const bytes = await readFuseFile(fs, "/out.gif");
    const offset = 13 + bytes[11]! * 3;
    assert.deepEqual([...bytes.subarray(offset, offset + 3)], rgb);
  }
});
