import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePng } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { rsvgConvertCommands } from "../../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert renders arcs and clipped paint through shell redirection", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(rsvgConvertCommands());
  try {
    await writeFuseFile(fs, "/input.svg", new TextEncoder().encode('<svg width="16" height="16"><defs><clipPath id="clip"><rect width="8" height="16"/></clipPath></defs><path d="M2 8a6 6 0 1 0 12 0a6 6 0 1 0-12 0" fill="red" clip-path="url(#clip)"/></svg>'));
    const result = await shell.exec("rsvg-convert < /input.svg > /output.png");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const image = decodePng(await readFuseFile(fs, "/output.png"));
    assert.deepEqual([image.width, image.height], [16, 16]);
    assert.deepEqual([...image.data.slice((8 * 16 + 4) * 4, (8 * 16 + 4) * 4 + 4)], [255, 0, 0, 255]);
    assert.deepEqual([...image.data.slice((8 * 16 + 12) * 4, (8 * 16 + 12) * 4 + 4)], [0, 0, 0, 0]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
