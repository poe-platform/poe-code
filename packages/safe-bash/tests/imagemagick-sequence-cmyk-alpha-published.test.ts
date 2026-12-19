import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled convert reduces CMYK alpha independently of black ink", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  const header = Buffer.from("id=ImageMagick version=1.0\nclass=DirectClass colors=0 matte=True\ncolumns=1 rows=1 depth=8\ncolorspace=CMYK compression=None\n\f\n:\x1a");
  try {
    await writeFuseFile(fs, "/a.miff", Buffer.concat([header, Buffer.from([10, 20, 30, 40, 50])]));
    await writeFuseFile(fs, "/b.miff", Buffer.concat([header, Buffer.from([50, 60, 70, 80, 90])]));
    const mean = await shell.exec("convert a.miff b.miff -evaluate-sequence Mean -depth 8 cmyka:mean.raw");
    assert.equal(mean.exitCode, 0, mean.stderr);
    assert.equal(mean.stderr, "");
    assert.deepEqual([...await readFuseFile(fs, "/mean.raw")], [30, 40, 50, 60, 70]);

    await writeFuseFile(fs, "/a.miff", Buffer.concat([header, Buffer.from([10, 20, 30, 100, 0])]));
    await writeFuseFile(fs, "/b.miff", Buffer.concat([header, Buffer.from([10, 20, 30, 0, 200])]));
    const median = await shell.exec("convert a.miff b.miff -evaluate-sequence Median -depth 8 cmyka:median.raw");
    assert.equal(median.exitCode, 0, median.stderr);
    assert.equal(median.stderr, "");
    assert.deepEqual([...await readFuseFile(fs, "/median.raw")], [10, 20, 30, 0, 200]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
