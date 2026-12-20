import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { rsvgConvertCommands } from "../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert clamps CSS alpha without losing fractional alpha", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(rsvgConvertCommands());
  try {
    const result = await shell.exec("rsvg-convert -o out.png", {
      stdin: '<svg width="24" height="8" color="hsla(0,100%,50%,128)"><rect width="8" height="8" fill="rgba(255,0,0,2)"/><rect x="8" width="8" height="8" fill="rgba(255,0,0,0.5)"/><rect x="16" width="8" height="8" fill="currentColor"/></svg>'
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const image = decodePng(await readFuseFile(fs, "/out.png"));
    for (const [x, alpha] of [[4, 255], [12, 128], [20, 255]] as const) {
      const offset = (4 * image.width + x) * 4;
      assert.deepEqual([...image.data.subarray(offset, offset + 4)], [255, 0, 0, alpha]);
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});
