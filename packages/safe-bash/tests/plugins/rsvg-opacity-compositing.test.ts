import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePng } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { rsvgConvertCommands } from "../../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert rounds group opacity before compositing", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(rsvgConvertCommands());
  try {
    await writeFuseFile(fs, "/in.svg", new TextEncoder().encode('<svg width="32" height="32"><rect width="32" height="32" fill="white"/><g opacity="0.5"><rect x="4" y="4" width="16" height="16" fill="red"/><rect x="12" y="12" width="16" height="16" fill="blue"/></g></svg>'));
    const result = await shell.exec("rsvg-convert -f png /in.svg -o /out.png");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const image = decodePng(await readFuseFile(fs, "/out.png"));
    for (const [position, expected] of [[4, [255, 127, 127, 255]], [12, [127, 127, 255, 255]]] as const) {
      const offset = (position * image.width + position) * 4;
      assert.deepEqual([...image.data.subarray(offset, offset + 4)], expected);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
