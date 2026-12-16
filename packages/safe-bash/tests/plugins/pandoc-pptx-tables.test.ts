import assert from "node:assert/strict";
import test from "node:test";
import {readZipArchiveEntries} from "@poe-code/office-package/zip-sync";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {Shell} from "../../src/shell/index.js";
import {pandocCommands} from "../../src/commands/pandoc/index.js";

test("pandoc exports captioned merged PPTX tables and preserves the destination on overflow", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({fs}).use(pandocCommands());
  const encode = (text: string) => new TextEncoder().encode(text);
  try {
    const input = encode('<table><caption>Harvest</caption><tr><th colspan="2">Fruit</th></tr><tr><td>Apple</td><td>2</td></tr><tfoot><tr><td>Total</td><td>2</td></tr></tfoot></table>');
    await writeFuseFile(fs, "/input.html", input);
    const result = await shell.exec("pandoc /input.html -o /output.pptx");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("W_LAYOUT_UNMEASURED"));
    const output = await readFuseFile(fs, "/output.pptx");
    const xml = new TextDecoder().decode(readZipArchiveEntries(output).get("ppt/slides/slide1.xml"));
    for (const value of ["Harvest", "Fruit", "Apple", "Total", 'gridSpan="2"']) assert.ok(xml.includes(value), value);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    const failed = await shell.exec("pandoc -f html -o /output.pptx", {stdin: '<table>' + '<tr><td>Row</td></tr>'.repeat(20) + '</table>'});
    assert.equal(failed.exitCode, 3, failed.stderr);
    assert.equal(failed.stdout, "");
    assert.ok(failed.stderr.includes("Table geometry overflows"));
    assert.deepEqual(await readFuseFile(fs, "/output.pptx"), output);
  } finally {await shell.dispose(); await fs.destroy();}
});
