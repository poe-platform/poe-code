import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePng } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { rsvgConvertCommands } from "../../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert uses librsvg luminance mask alpha", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(rsvgConvertCommands());
  try {
    for (const [color, alpha] of [["red", 54], ["blue", 18]] as const) {
      await writeFuseFile(fs, "/in.svg", new TextEncoder().encode(`<svg width="32" height="32"><defs><mask id="cut" mask-type="luminance"><rect x="8" y="10" width="8" height="4" fill="${color}"/></mask></defs><rect x="4" y="8" width="16" height="8" fill="red" mask="url(#cut)"/></svg>`));
      const result = await shell.exec("rsvg-convert -f png /in.svg -o /out.png");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      const image = decodePng(await readFuseFile(fs, "/out.png"));
      const offset = (10 * 32 + 8) * 4;
      assert.deepEqual([...image.data.subarray(offset, offset + 4)], [255, 0, 0, alpha]);
      assert.deepEqual([...image.data.subarray(offset - 4, offset)], [0, 0, 0, 0]);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
