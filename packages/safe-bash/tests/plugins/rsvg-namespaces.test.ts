import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { rsvgConvertCommands } from "../../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert respects namespaces and preserves output on invalid roots", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(rsvgConvertCommands());
  try {
    await writeFuseFile(fs, "/input.svg", new TextEncoder().encode('<svg xmlns:f="urn:foreign" width="2" height="2"><rect width="2" height="2" fill="red" f:fill="blue"/><f:rect width="2" height="2" fill="green"/></svg>'));
    const result = await shell.exec("rsvg-convert -o /page.png /input.svg");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    const output = await readFuseFile(fs, "/page.png");
    assert.deepEqual([...decodePng(output).data.slice(0, 4)], [255, 0, 0, 255]);
    await writeFuseFile(fs, "/input.svg", new TextEncoder().encode('<svg xmlns="urn:foreign" width="2" height="2"/>'));
    const invalid = await shell.exec("rsvg-convert -o /page.png /input.svg");
    assert.equal(invalid.exitCode, 1);
    assert.ok(invalid.stderr.includes("Expected SVG document"));
    assert.equal(invalid.stdout, "");
    assert.deepEqual(await readFuseFile(fs, "/page.png"), output);
  } finally { await shell.dispose(); await fs.destroy(); }
});
