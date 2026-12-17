import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { rsvgConvertCommands } from "../../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert sizes a percentage SVG on a page and preserves output on invalid sizing", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(rsvgConvertCommands());
  try {
    const input = new TextEncoder().encode('<svg width="100%" height="100%" viewBox="0 0 8 4"><rect width="8" height="4" fill="red"/></svg>');
    await writeFuseFile(fs, "/diagram.svg", input);
    const result = await shell.exec("rsvg-convert --width=12 --height=6 --keep-aspect-ratio --page-width=16 --page-height=10 --left=2 --top=1 --background-color=white -o /page.png /diagram.svg");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    const output = await readFuseFile(fs, "/page.png");
    const image = decodePng(output);
    assert.deepEqual([image.width, image.height], [16, 10]);
    assert.deepEqual([...image.data.slice(0, 4)], [255, 255, 255, 255]);
    assert.deepEqual([...image.data.slice((16 + 2) * 4, (16 + 3) * 4)], [255, 0, 0, 255]);
    const invalid = await shell.exec("rsvg-convert --zoom=0 -o /page.png /diagram.svg");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.ok(invalid.stderr.includes("rsvg-convert:"));
    assert.deepEqual(await readFuseFile(fs, "/page.png"), output);
    assert.deepEqual(await readFuseFile(fs, "/diagram.svg"), input);
  } finally { await shell.dispose(); }
});
