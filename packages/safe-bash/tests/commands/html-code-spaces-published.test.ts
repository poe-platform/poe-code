import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { htmlToMarkdownCommands } from "../../src/commands/html-to-markdown/index.js";

test("published HTML converter preserves code spaces in headings and cells", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(htmlToMarkdownCommands());
  const stdin = "<h1> before  <code>a  b</code> after </h1><table><tr><th><code> é  | </code></th></tr></table>";
  const expected = "# before `a  b` after\n\n| `  é  \\|  ` |\n| --- |\n";
  try {
    const result = await shell.exec("html-to-markdown > /page.md", { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/page.md")), expected);
    shell.use(htmlToMarkdownCommands({ replace: true, limits: { maxTableCellBytes: Buffer.byteLength("`  é  \\|  `") - 1 } }));
    const limited = await shell.exec("html-to-markdown", { stdin });
    assert.equal(limited.exitCode, 1);
    assert.equal(limited.stdout, "");
    assert.match(limited.stderr, /rendered bytes limit/);
  } finally { await shell.dispose(); }
});
