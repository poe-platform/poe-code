import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { rsvgConvertCommands } from "../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert applies mixed-case CSS paint declarations", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(rsvgConvertCommands());
  try {
    const result = await shell.exec("rsvg-convert -o out.png", {
      stdin: '<svg width="16" height="8"><style>path { STROKE:red !important }</style><rect width="8" height="8" fill="blue" style="FILL:red"/><path d="M8 4H16" stroke="blue" stroke-width="8" style="stroke:blue"/></svg>'
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const image = decodePng(await readFuseFile(fs, "/out.png"));
    for (const x of [4, 12]) {
      const offset = (4 * image.width + x) * 4;
      assert.deepEqual([...image.data.subarray(offset, offset + 4)], [255, 0, 0, 255]);
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});
