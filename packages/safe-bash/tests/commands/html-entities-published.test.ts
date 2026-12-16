import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { htmlToMarkdownCommands } from "../../src/commands/html-to-markdown/index.js";

test("published HTML converter decodes character references through shell redirection", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(htmlToMarkdownCommands());
  try {
    const result = await shell.exec("html-to-markdown > /page.md", {
      stdin: '<p>Caf&eacute; &alpha; &copy &#128; &amp;</p><img alt="&copycat" src="/a?x=1&copy=2">',
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/page.md")),
      "Café α © € \\&\n\n![\\&copycat](</a?x=1&copy=2>)\n");
  } finally { await shell.dispose(); }
});
