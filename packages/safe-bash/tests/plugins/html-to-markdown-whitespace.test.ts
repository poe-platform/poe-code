import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { evalSyncHtmlToMarkdown, htmlToMarkdownCommands } from "../../src/commands/html-to-markdown/index.js";

test("published HTML shortcut and shell preserve Unicode whitespace on repeated calls", async () => {
  const stdin = "<p>\u00a0x\u2003\ufeff</p>";
  const expected = "\u00a0x\u2003\ufeff\n";
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(htmlToMarkdownCommands());
  try {
    for (let call = 0; call < 2; call++) {
      const shortcut = evalSyncHtmlToMarkdown(Buffer.from(stdin), []);
      if (shortcut !== undefined) assert.equal(shortcut, expected);
      const result = await shell.exec("html-to-markdown", { stdin });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected);
    }
    const redirected = await shell.exec("html-to-markdown > /page.md", { stdin });
    assert.equal(redirected.exitCode, 0, redirected.stderr);
    assert.equal(redirected.stdout, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/page.md")).toString(), expected);
    shell.use(htmlToMarkdownCommands({ replace: true, limits: { maxOutputBytes: Buffer.byteLength(expected) - 1 } }));
    const limited = await shell.exec("html-to-markdown", { stdin });
    assert.equal(limited.exitCode, 1);
    assert.equal(limited.stdout, "");
    assert.match(limited.stderr, /limit exceeded/);
  } finally { await shell.dispose(); }
});
