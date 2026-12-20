import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { decodePng } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { rsvgConvertCommands } from "../../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert accepts mixed-case formats and preserves output for unknown formats", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(rsvgConvertCommands());
  try {
    const result = await shell.exec("rsvg-convert --format=PnG -o /Result.PNG", {
      stdin: '<svg width="12" height="8"><rect width="12" height="8" fill="red"/></svg>'
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    const output = await readFuseFile(fs, "/Result.PNG");
    const image = decodePng(output);
    assert.deepEqual([image.width, image.height], [12, 8]);
    assert.deepEqual([...image.data], Array.from({ length: 96 }, () => [255, 0, 0, 255]).flat());
    const invalid = await shell.exec("rsvg-convert -f Unknown -o /Result.PNG");
    assert.equal(invalid.exitCode, 1);
    assert.ok(invalid.stderr.includes("unsupported format"));
    assert.deepEqual(await readFuseFile(fs, "/Result.PNG"), output);
  } finally { await shell.dispose(); }
});
