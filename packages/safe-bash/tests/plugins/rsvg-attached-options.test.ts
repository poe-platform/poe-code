import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { rsvgConvertCommands } from "../../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert accepts attached values without consuming the input filename", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(rsvgConvertCommands());
  try {
    await writeFuseFile(fs, "/input.svg", new TextEncoder().encode('<svg width="12" height="8"><rect width="12" height="8" fill="yellow"/></svg>'));
    const result = await shell.exec("rsvg-convert -fpng -w6 /input.svg -o/output.png");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    const output = await readFuseFile(fs, "/output.png");
    const image = decodePng(output);
    assert.deepEqual([image.width, image.height], [6, 4]);
    assert.deepEqual([...image.data], Array.from({ length: 24 }, () => [255, 255, 0, 255]).flat());
    const invalid = await shell.exec("rsvg-convert -qvalue /input.svg -o/output.png");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stderr, "rsvg-convert: unsupported option -qvalue\n");
    assert.deepEqual(await readFuseFile(fs, "/output.png"), output);
  } finally { await shell.dispose(); }
});
