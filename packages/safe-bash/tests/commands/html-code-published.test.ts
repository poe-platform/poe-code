import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { htmlToMarkdownCommands } from "../../src/commands/html-to-markdown/index.js";

test("published HTML converter composes adjacent code through shell redirection", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(htmlToMarkdownCommands());
  try {
    const result = await shell.exec("html-to-markdown > /code.md", {
      stdin: "<span><code>a</code></span><code></code><code>b</code> <code>c</code>",
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/code.md")), "`ab` `c`\n");
  } finally { await shell.dispose(); }
});
