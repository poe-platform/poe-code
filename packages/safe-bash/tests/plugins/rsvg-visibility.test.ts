import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePng } from "@poe-code/pdf-ast";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { rsvgConvertCommands } from "../../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert restores visible descendants while preserving hidden siblings", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(rsvgConvertCommands());
  try {
    const input = new TextEncoder().encode('<svg width="3" height="1"><g visibility="hidden"><rect width="1" height="1"/><rect x="1" width="1" height="1" visibility="visible" fill="red"/></g><g display="none"><rect x="2" width="1" height="1" visibility="visible"/></g></svg>');
    await writeFuseFile(fs, "/input.svg", input);
    const result = await shell.exec("rsvg-convert < /input.svg > /output.png");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const image = decodePng(await readFuseFile(fs, "/output.png"));
    assert.deepEqual([image.width, image.height], [3, 1]);
    assert.deepEqual([...image.data], [0, 0, 0, 0, 255, 0, 0, 255, 0, 0, 0, 0]);
    assert.deepEqual(await readFuseFile(fs, "/input.svg"), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
