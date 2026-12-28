import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { rsvgConvertCommands } from "../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert inherits unset fill and stroke on stdin", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(rsvgConvertCommands());
  try {
    await writeFuseFile(fs, "/in.svg", new TextEncoder().encode('<svg width="8" height="4"><g fill="red" stroke="red"><rect width="2" height="2" fill=" UnSeT " stroke="none"/><rect x="5" y="1" width="2" height="2" fill="none" style="stroke: UnSeT" stroke-width="2"/></g></svg>'));
    const result = await shell.exec("rsvg-convert < in.svg > out.png");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    const image = decodePng(await readFuseFile(fs, "/out.png"));
    assert.equal(image.width, 8);
    assert.equal(image.height, 4);
    assert.deepEqual([...image.data], Array.from({ length: 32 }, (_, index) =>
      index % 8 >= 4 || index < 16 && index % 8 < 2 ? [255, 0, 0, 255] : [0, 0, 0, 0]).flat());
  } finally { await shell.dispose(); await fs.destroy(); }
});
