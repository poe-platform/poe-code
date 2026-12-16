import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { htmlqCommands } from "../../src/commands/htmlq/index.js";

test("published htmlq resolves selected SVG and HTML hrefs without modifying input", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(htmlqCommands());
  const input = new TextEncoder().encode('<svg><a href="x" xlink:href="keep">X</a></svg><a href="y">Y</a>');
  try {
    await writeFuseFile(fs, "/input", input);
    const result = await shell.exec("htmlq a -a href -b https://e.test/ -f /input");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "https://e.test/x\nhttps://e.test/y\n");
    assert.deepEqual(await readFuseFile(fs, "/input"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["input"]);
  } finally { await shell.dispose(); }
});
