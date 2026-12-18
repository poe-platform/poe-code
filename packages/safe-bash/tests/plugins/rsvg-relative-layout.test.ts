import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { rsvgConvertCommands } from "../../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert resolves relative geometry and preserves files on failure", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(rsvgConvertCommands());
  try {
    const input = new TextEncoder().encode('<svg width="4em" height="2em" font-size="8"><rect x="25%" y="25%" width="2em" height="1em" fill="red"/></svg>');
    await writeFuseFile(fs, "/diagram.svg", input);
    const result = await shell.exec("rsvg-convert -o /page.png /diagram.svg");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    const output = await readFuseFile(fs, "/page.png");
    const image = decodePng(output);
    assert.deepEqual([image.width, image.height], [32, 16]);
    assert.deepEqual([...image.data.slice(0, 4)], [0, 0, 0, 0]);
    const offset = (6 * 32 + 12) * 4;
    assert.deepEqual([...image.data.slice(offset, offset + 4)], [255, 0, 0, 255]);
    const invalid = await shell.exec("rsvg-convert --zoom=0 -o /page.png /diagram.svg");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.ok(invalid.stderr.includes("rsvg-convert:"));
    assert.deepEqual(await readFuseFile(fs, "/page.png"), output);
    assert.deepEqual(await readFuseFile(fs, "/diagram.svg"), input);
  } finally { await shell.dispose(); await fs.destroy(); }
});
