import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { parseHtmlBlocks } from "./html.js";
import { runSofficeFileCli } from "./index.js";

for (const [attribute, first] of [["", 1], [' start="1"', 1], [' start="5"', 5], [' start="0"', 0], [' start="-2"', -2], [' start="invalid"', 1]] as const) {
  test(`HTML ordered list${attribute || " default"} preserves numbering in PDF and source bytes`, async () => {
    const input = new TextEncoder().encode(`<ol${attribute}><li>Alpha</li><li>Beta</li></ol>`);
    const filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/list.html", input);
    const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/list.html"], {
      filesystem,
      stdout: { async write() {} },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(await readFuseFile(filesystem, "/output/list.pdf"));
    assert.deepEqual(pdf.extractPages({ mode: "raw" }).flatMap(page => page.blocks.flatMap(block => block.lines.map(line => line.text))),
      [`${first}. Alpha`, `${first + 1}. Beta`]);
    assert.deepEqual(await readFuseFile(filesystem, "/list.html"), input);
  });
}

test("HTML nested ordered lists keep independent starts and resume their parent counter", () => {
  const blocks = parseHtmlBlocks('<ol start="5"><li>Alpha<ol start="9"><li>Child<li>Other</ol><li>Beta<ol><li>Default</ol></ol><ol><li>Restart</ol>');
  assert.deepEqual(blocks.map(block => block.text), ["5. Alpha", "9. Child", "10. Other", "6. Beta", "1. Default", "1. Restart"]);
});
