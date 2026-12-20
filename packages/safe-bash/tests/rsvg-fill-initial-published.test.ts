import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { rsvgConvertCommands } from "../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert resets initial fill and preserves inherited fill on stdin", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(rsvgConvertCommands());
  try {
    await writeFuseFile(fs, "/in.svg", new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3"><g fill="red"><rect width="2" height="2" fill="initial"/><rect x="2" width="2" height="2" fill="inherit"/></g></svg>'));
    const result = await shell.exec("rsvg-convert < in.svg > out.png");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    const image = decodePng(await readFuseFile(fs, "/out.png"));
    assert.equal(image.width, 4);
    assert.equal(image.height, 3);
    assert.deepEqual([...image.data], Array.from({ length: 12 }, (_, index) =>
      index >= 8 ? [0, 0, 0, 0] : index % 4 < 2 ? [0, 0, 0, 255] : [255, 0, 0, 255]).flat());
  } finally { await shell.dispose(); await fs.destroy(); }
});
