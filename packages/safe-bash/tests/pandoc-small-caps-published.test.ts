import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, writeFuseFile} from "@poe-code/safe-fs/core";
import {Shell} from "../src/shell/index.js";
import {pandocCommands} from "../src/commands/pandoc/index.js";

test("bundled Pandoc reads HTML small caps semantically and preserves span attributes", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs, cwd: "/"}).use(pandocCommands());
  const str = {t: "Str", c: "Tiny"}, caps = {t: "SmallCaps", c: [str]};
  try {
    await writeFuseFile(fs, "/input.html", new TextEncoder().encode(
      '<p><span class="smallcaps">Tiny</span><span style="font-variant:small-caps">Tiny</span>' +
      '<span id="label" class="before smallcaps after" title="Label">Tiny</span>' +
      '<span class="ordinary">Tiny</span><strong>Tiny</strong></p>'
    ));
    const result = await shell.exec("pandoc -f html -t json input.html");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout).blocks, [{t: "Para", c: [
      caps, caps,
      {t: "Span", c: [["label", ["before", "after"], [["title", "Label"]]], [caps]]},
      {t: "Span", c: [["", ["ordinary"], []], [str]]},
      {t: "Strong", c: [str]}
    ]}]);
    await writeFuseFile(fs, "/input.html", new TextEncoder().encode('<p><span class="smallcaps">Tiny</span></p>'));
    const html = await shell.exec("pandoc -f html -t html input.html");
    assert.equal(html.exitCode, 0, html.stderr);
    assert.equal(html.stderr, "");
    assert.equal(html.stdout, '<p><span class="smallcaps">Tiny</span></p>\n');
  } finally {await shell.dispose(); await fs.destroy();}
});
