import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { decodePng } from "@poe-code/pdf-ast";
import { Shell } from "../src/shell/index.js";
import { rsvgConvertCommands } from "../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert renders modern RGB paint and slash-alpha backgrounds", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(rsvgConvertCommands());
  try {
    const result = await shell.exec("rsvg-convert -b 'rgba(255 0 0 / 50%)' -o out.png", {
      stdin: '<svg width="4" height="3"><rect width="2" height="2" fill="rgb(0 255 0 / 100%)" opacity="1"/></svg>',
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const image = decodePng(await readFuseFile(fs, "/out.png"));
    assert.deepEqual([image.width, image.height], [4, 3]);
    assert.deepEqual([...image.data.slice(0, 4)], [0, 255, 0, 255]);
    assert.deepEqual([...image.data.slice(-4)], [255, 0, 0, 128]);
  } finally { await shell.dispose(); await fs.destroy(); }
});
