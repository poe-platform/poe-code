import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { htmlToMarkdownCommands } from "../../src/commands/html-to-markdown/index.js";

test("published HTML converter preserves structure through shell redirection and cell limits", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(htmlToMarkdownCommands({ limits: { maxTableCells: 6 } }));
  try {
    const result = await shell.exec("html-to-markdown > /page.md", {
      stdin: '<ol reversed start="0"><li>a<li>b</ol><table><tr><th colspan="2">AB<th>C<tr><td>a<td>b<td>c</table>',
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/page.md")), "- 0\\. a\n- -1\\. b\n\n| AB |  | C |\n| --- | --- | --- |\n| a | b | c |\n");
    const limited = await shell.exec("html-to-markdown", { stdin: '<table><tr><th colspan="7">wide</table>' });
    assert.equal(limited.exitCode, 1);
    assert.equal(limited.stdout, "");
    assert.match(limited.stderr, /cells limit exceeded/);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["page.md"]);
  } finally { await shell.dispose(); }
});

test("published HTML converter keeps paragraph links valid and limits repeated wrappers", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(htmlToMarkdownCommands());
  const stdin = '<a href="/a"><p>one</p><p>two</p></a>';
  try {
    const result = await shell.exec("html-to-markdown", { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '[one](</a>)\n\n[two](</a>)\n');
    shell.use(htmlToMarkdownCommands({ replace: true, limits: { maxOutputBytes: 23 } }));
    const limited = await shell.exec("html-to-markdown", { stdin });
    assert.equal(limited.exitCode, 1);
    assert.equal(limited.stdout, "");
    assert.match(limited.stderr, /rendered bytes limit/);
  } finally { await shell.dispose(); }
});
