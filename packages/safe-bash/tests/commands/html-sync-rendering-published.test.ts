import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { printfCommands } from "../../src/commands/printf/index.js";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { evalSyncHtmlToMarkdown, htmlToMarkdownCommands } from "../../src/commands/html-to-markdown/index.js";

const html = "<p><em>a</em><em>b</em></p><p><strong>a</strong><b>b</b></p><pre><b>x</b></pre><p>plain</p>";
const expected = "*ab*\n\n**ab**\n\n```\nx\n```\n\nplain\n";

test("published sync HTML evaluator defers formatting to the command", () => {
  const result = evalSyncHtmlToMarkdown(Buffer.from(html), []);
  if (result !== undefined) assert.equal(result, expected);
  assert.equal(evalSyncHtmlToMarkdown(Buffer.from("<p>plain</p>"), []), "plain\n");
});

test("published HTML converter preserves formatting through shell substitution and redirection", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(htmlToMarkdownCommands()).use(printfCommands());
  await writeFuseFile(fs, "/page.html", Buffer.from(html));
  try {
    const result = await shell.exec('markdown="$(html-to-markdown /page.html)"; printf "%s\\n" "$markdown" > /page.md');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/page.md")), expected);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/page.html")), html);
    shell.use(htmlToMarkdownCommands({ replace: true, limits: { maxOutputBytes: Buffer.byteLength(expected) - 1 } }));
    const limited = await shell.exec("html-to-markdown /page.html");
    assert.equal(limited.exitCode, 1);
    assert.equal(limited.stdout, "");
    assert.match(limited.stderr, /rendered bytes limit/);
  } finally { await shell.dispose(); }
});
