import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePng } from "@poe-code/pdf-ast";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { rsvgConvertCommands } from "../../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert leaves a currentColor background transparent", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(rsvgConvertCommands());
  try {
    const result = await shell.exec("rsvg-convert -b currentColor > /output.png", {
      stdin: '<svg width="4" height="3" color="red"><rect width="2" height="2" color="blue" fill="currentColor" opacity="1"/></svg>',
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const image = decodePng(await readFuseFile(fs, "/output.png"));
    assert.deepEqual([image.width, image.height], [4, 3]);
    assert.deepEqual([...image.data.slice(0, 4)], [0, 0, 255, 255]);
    assert.deepEqual([...image.data.slice(-4)], [0, 0, 0, 0]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
