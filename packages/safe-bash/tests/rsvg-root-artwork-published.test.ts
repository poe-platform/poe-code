import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { rsvgConvertCommands } from "../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert preserves root artwork beyond its viewport", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(rsvgConvertCommands());
  try {
    const result = await shell.exec("rsvg-convert --page-width 12 --page-height 8 --left 1 --top 1 -o page.png", {
      stdin: '<svg width="8" height="4"><rect width="9" height="5" fill="red" opacity="1"/></svg>'
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const image = decodePng(await readFuseFile(fs, "/page.png"));
    assert.deepEqual([image.width, image.height], [12, 8]);
    assert.deepEqual([...image.data.slice((5 * 12 + 9) * 4, (5 * 12 + 9) * 4 + 4)], [255, 0, 0, 255]);
    assert.equal(image.data.filter((value, offset) => offset % 4 === 3 && value === 255).length, 45);
  } finally { await shell.dispose(); await fs.destroy(); }
});
