import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled ImageMagick applies and resets caption word breaking through Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands({ limits: { maxInputBytes: 65536 } }));
  try {
    const result = await shell.exec("magick -pointsize 12 -size 20x -word-break Normal caption:longword -word-break BreakWord caption:longword +word-break caption:longword -format '%wx%h:%[caption:lines];' info:/out");
    assert.equal(result.exitCode, 0, result.stderr);
    const expected = "20x42:3;20x42:3;20x42:3;";
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), expected);
    const invalid = await shell.exec("magick -word-break bogus caption:longword info:/out");
    assert.notEqual(invalid.exitCode, 0);
    assert.ok(invalid.stderr.includes("invalid argument for option '-word-break'"), invalid.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), expected);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
