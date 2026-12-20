import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { rsvgConvertCommands } from "../../src/commands/rsvg-convert/index.js";

test("bundled rsvg-convert rejects non-decimal zoom without replacing its output", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(rsvgConvertCommands());
  const stdin = '<svg width="12" height="8"><rect width="12" height="8" fill="red"/></svg>';
  try {
    const valid = await shell.exec("rsvg-convert --zoom=+1e0 -o /result.png", { stdin });
    assert.equal(valid.exitCode, 0, valid.stderr);
    assert.equal(valid.stdout, "");
    const original = await readFuseFile(fs, "/result.png");
    assert.deepEqual([...original.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    const invalid = await shell.exec("rsvg-convert -z 0x2 -o /result.png", { stdin });
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.equal(invalid.stderr, "rsvg-convert: invalid value for -z\n");
    assert.deepEqual(await readFuseFile(fs, "/result.png"), original);
  } finally { await shell.dispose(); }
});
