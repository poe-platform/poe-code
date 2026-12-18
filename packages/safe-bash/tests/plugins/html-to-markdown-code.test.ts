import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { evalSyncHtmlToMarkdown, htmlToMarkdownCommands } from "../../src/commands/html-to-markdown/index.js";

test("published HTML converter preserves inline code spaces through fallback and redirection", async () => {
  const stdin = "<p><code> a </code></p>";
  const expected = "`  a  `\n";
  const sync = evalSyncHtmlToMarkdown(Buffer.from(stdin), []);
  if (sync !== undefined) assert.equal(sync, expected);
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(htmlToMarkdownCommands());
  try {
    const result = await shell.exec("html-to-markdown > /code.md", { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/code.md")), expected);
    shell.use(htmlToMarkdownCommands({ replace: true, limits: { maxOutputBytes: 7 } }));
    const limited = await shell.exec("html-to-markdown", { stdin });
    assert.equal(limited.exitCode, 1);
    assert.equal(limited.stdout, "");
    assert.match(limited.stderr, /rendered bytes limit exceeded/u);
  } finally { await shell.dispose(); }
});
