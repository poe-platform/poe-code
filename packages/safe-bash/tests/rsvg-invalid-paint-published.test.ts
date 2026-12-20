import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { decodePng } from "@poe-code/pdf-ast";
import { Shell } from "../src/shell/index.js";
import { rsvgConvertCommands } from "../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert ignores invalid fill while rejecting invalid backgrounds", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(rsvgConvertCommands());
  try {
    const stdin = '<svg width="4" height="3"><g fill="red"><rect width="2" height="2" fill="rgba(1,2,3,4,5)"/></g></svg>';
    const result = await shell.exec("rsvg-convert -o out.png", { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const image = decodePng(await readFuseFile(fs, "/out.png"));
    assert.deepEqual([image.width, image.height], [4, 3]);
    assert.deepEqual([...image.data], Array.from({ length: 12 }, (_, index) => index < 8 && index % 4 < 2
      ? [255, 0, 0, 255] : [0, 0, 0, 0]).flat());
    const invalidBackground = await shell.exec("rsvg-convert -b invalid", { stdin });
    assert.equal(invalidBackground.exitCode, 1);
    assert.match(invalidBackground.stderr, /Invalid SVG background color/);
  } finally { await shell.dispose(); await fs.destroy(); }
});
