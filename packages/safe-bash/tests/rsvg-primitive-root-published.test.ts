import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { rsvgConvertCommands } from "../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert preserves root overflow and covers fractional edges once", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(rsvgConvertCommands());
  try {
    for (const [width, args, size, position, alpha] of [
      [9, "--page-width 12 --page-height 8 --left 1 --top 1", [12, 8], [9, 5], 255],
      [8, "-w 8.5 -h 4", [9, 4], [8, 2], 128]
    ] as const) {
      const result = await shell.exec(`rsvg-convert ${args} -o out.png`, {
        stdin: `<svg width="8" height="4"><rect width="${width}" height="5" fill="red"/></svg>`
      });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const image = decodePng(await readFuseFile(fs, "/out.png"));
      assert.deepEqual([image.width, image.height], size);
      const offset = (position[1] * image.width + position[0]) * 4;
      assert.deepEqual([...image.data.subarray(offset, offset + 4)], [255, 0, 0, alpha]);
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});
