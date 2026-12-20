import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { decodePng } from "@poe-code/pdf-ast";
import { Shell } from "../src/shell/index.js";
import { rsvgConvertCommands } from "../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert preserves named purple artwork paint and backgrounds", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(rsvgConvertCommands());
  try {
    const result = await shell.exec("rsvg-convert -b RebeccaPurple -o out.png", {
      stdin: '<svg width="4" height="3"><rect width="2" height="2" fill="rebeccapurple" opacity="1"/></svg>',
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const image = decodePng(await readFuseFile(fs, "/out.png"));
    assert.deepEqual([image.width, image.height], [4, 3]);
    assert.deepEqual([...image.data], Array.from({ length: 12 }, () => [102, 51, 153, 255]).flat());
  } finally { await shell.dispose(); await fs.destroy(); }
});
