import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { htmlToMarkdownCommands } from "../../src/commands/html-to-markdown/index.js";

test("published HTML converter admits exact output bytes through shell redirection", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(htmlToMarkdownCommands({ limits: { maxOutputBytes: 7 } }));
  const stdin = "<p>é😀</p> \n\t";
  try {
    const result = await shell.exec("html-to-markdown > /page.md", { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const bytes = await readFuseFile(fs, "/page.md");
    assert.equal(bytes.length, 7);
    assert.equal(new TextDecoder().decode(bytes), "é😀\n");
    shell.use(htmlToMarkdownCommands({ replace: true, limits: { maxOutputBytes: 6 } }));
    const limited = await shell.exec("html-to-markdown", { stdin });
    assert.equal(limited.exitCode, 1);
    assert.equal(limited.stdout, "");
    assert.match(limited.stderr, /rendered bytes limit/);
  } finally { await shell.dispose(); }
});
