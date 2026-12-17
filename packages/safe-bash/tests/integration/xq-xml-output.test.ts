import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { xqCommands } from "../../src/commands/xq/index.js";

test("published xq writes XML and wraps selected values through the shell", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(xqCommands());
  try {
    const result = await shell.exec("xq -x --xml-root=result '.root.item'", {
      stdin: Buffer.from("<root><item>a&amp;b</item></root>"),
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "<result>a&amp;b</result>\n");
    assert.equal(result.stderr, "");
    const raw = await shell.exec("xq -r '.root'", { stdin: Buffer.from("<root>value</root>") });
    assert.equal(raw.exitCode, 0, raw.stderr);
    assert.equal(raw.stdout, "value\n");
  } finally { await shell.dispose(); }
});

test("published xq edits virtual files and preserves them on failure", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xml", new TextEncoder().encode("<root>old</root>"));
  const shell = new Shell({ fs }).use(xqCommands());
  try {
    const result = await shell.exec('xq -xi \'.root = "new"\' /input.xml');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.xml")), "<root>new</root>\n");
    const failed = await shell.exec('xq -xi \'error("stop")\' /input.xml');
    assert.equal(failed.exitCode, 5);
    assert.equal(failed.stdout, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.xml")), "<root>new</root>\n");
  } finally { await shell.dispose(); }
});
