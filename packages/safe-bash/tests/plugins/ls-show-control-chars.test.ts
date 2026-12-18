import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { lsCommands } from "../../src/commands/ls/index.js";

test("bundled ls accepts literal control characters and preserves escaping", async t => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/data");
  await writeFuseFile(fs, "/data/a\tb\nc", new Uint8Array());
  const shell = new Shell({ fs }).use(lsCommands());
  t.after(() => shell.dispose());
  for (const [options, expected] of [
    ["--quoting-style=literal", "a\tb\nc\n"],
    ["-b", "a\\tb\\nc\n"],
  ]) {
    const result = await shell.exec(`ls --show-control-chars ${options} /data`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  }
});
