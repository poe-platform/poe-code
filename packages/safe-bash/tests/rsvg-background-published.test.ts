import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { decodePng } from "@poe-code/pdf-ast";
import { Shell } from "../src/shell/index.js";
import { rsvgConvertCommands } from "../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert validates backgrounds before publishing artwork", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(rsvgConvertCommands());
  const stdin = '<svg width="4" height="3"><rect width="2" height="2" fill="blue" opacity="1"/></svg>';
  try {
    await writeFuseFile(fs, "/out.png", new TextEncoder().encode("original"));
    const invalid = await shell.exec("rsvg-convert -b NONE -o out.png", { stdin });
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.equal(invalid.stderr, "rsvg-convert: Invalid SVG background color\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.png")), "original");
    const valid = await shell.exec("rsvg-convert -b None -o out.png", { stdin });
    assert.equal(valid.exitCode, 0, valid.stderr);
    assert.equal(valid.stderr, "");
    const image = decodePng(await readFuseFile(fs, "/out.png"));
    assert.deepEqual([...image.data.slice(0, 4)], [0, 0, 255, 255]);
    assert.deepEqual([...image.data.slice(-4)], [0, 0, 0, 0]);
  } finally { await shell.dispose(); await fs.destroy(); }
});
