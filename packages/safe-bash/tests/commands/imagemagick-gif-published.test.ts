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

test("published imagemagick restores the canvas across transient frame chains", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(imagemagickCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec([
    "magick '(' -size 2x1 -delay 1x24 -dispose None xc:red -repage 4x3+1+0 ')'",
    "'(' -size 1x1 -delay 10 -dispose Previous xc:blue -repage 4x3+2+1 ')'",
    "'(' -size 1x1 -delay 1x3 -dispose Previous xc:yellow -repage 4x3+0+2 ')'",
    "'(' -size 1x1 -delay 5x50 -dispose None xc:white -repage 4x3+3+0 ')'",
    "-loop 4 -background black -coalesce -layers OptimizeFrame -format '%s:%wx%h%O:%T:%D;' info:",
  ].join(" "));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "0:4x3+0+0:1:None;1:1x1+2+1:10:Previous;2:1x1+0+2:1:Previous;3:1x1+3+0:5:Previous;");
});
