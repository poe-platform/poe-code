import assert from "node:assert/strict";
import test from "node:test";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {Shell} from "../../src/shell/index.js";
import {pandocCommands} from "../../src/commands/pandoc/index.js";

test("published pandoc renders structured templates and preserves output on template failure", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({fs}).use(pandocCommands());
  const encode = (text: string) => new TextEncoder().encode(text);
  try {
    await writeFuseFile(fs, "/template.html", encode("$for(author)$$author.name/uppercase$:$it$$sep$, $endfor$|$body$"));
    const command = `pandoc -f commonmark -t html --template=/template.html --variable-json='author:[{"name":"Ada"},{"name":"Grace"}]' -o /result.html`;
    const result = await shell.exec(command, {stdin: "Hello"});
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    const output = await readFuseFile(fs, "/result.html");
    assert.equal(new TextDecoder().decode(output), "ADA:true, GRACE:true|<p>Hello</p>\n");
    await writeFuseFile(fs, "/template.html", encode("$author/unknown$"));
    const failed = await shell.exec(command, {stdin: "Hello"});
    assert.equal(failed.exitCode, 5);
    assert.ok(failed.stderr.includes("E_UNSUPPORTED_FEATURE"));
    assert.equal(failed.stdout, "");
    assert.deepEqual(await readFuseFile(fs, "/result.html"), output);
  } finally {await shell.dispose(); await fs.destroy();}
});
