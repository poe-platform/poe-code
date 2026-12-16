import assert from "node:assert/strict";
import test from "node:test";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {Shell} from "../../src/shell/index.js";
import {pandocCommands} from "../../src/commands/pandoc/index.js";

test("published pandoc includes uncited references and preserves output on missing references", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({fs}).use(pandocCommands());
  try {
    await writeFuseFile(fs, "/refs.json", new TextEncoder().encode(JSON.stringify([
      {id: "doe", type: "book", title: "An uncited book", author: [{family: "Doe"}], issued: {"date-parts": [[2020]]}}
    ])));
    const command = "pandoc -f markdown -t html --citeproc --bibliography=/refs.json -o /result.html";
    const result = await shell.exec(command + " -M 'nocite=@*'", {stdin: "Hello.\n"});
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    const output = await readFuseFile(fs, "/result.html");
    const html = new TextDecoder().decode(output);
    assert.ok(html.includes('<p>Hello.</p>\n<div id="refs"'));
    assert.ok(html.includes("An uncited book"));
    assert.ok(!html.includes('class="citation"'));
    const metadataOnly = await shell.exec("pandoc -f markdown -t html --citeproc --bibliography=/refs.json", {
      stdin: "---\nnocite: '@*'\n---\n"
    });
    assert.equal(metadataOnly.exitCode, 0, metadataOnly.stderr);
    assert.equal(metadataOnly.stderr, "");
    assert.ok(metadataOnly.stdout.startsWith('<div id="refs"'));
    assert.ok(metadataOnly.stdout.includes("An uncited book"));
    const failed = await shell.exec(command + " -M 'nocite=@missing'", {stdin: "Hello.\n"});
    assert.notEqual(failed.exitCode, 0);
    assert.ok(failed.stderr.includes("Missing CSL reference: missing"));
    assert.equal(failed.stdout, "");
    assert.deepEqual(await readFuseFile(fs, "/result.html"), output);
  } finally {await shell.dispose(); await fs.destroy();}
});
