import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { parseHtmlBlocks } from "./html.js";
import { runSofficeFileCli } from "./index.js";

for (const [attributes, markers] of [
  ['start="1"', ["1", "2"]],
  ['type="I"', ["I", "II"]],
  ['type="i"', ["i", "ii"]],
  ['type="A"', ["A", "B"]],
  ['type="a"', ["a", "b"]],
  ['type="1"', ["1", "2"]],
  ['type="unknown"', ["1", "2"]],
  ['type="A" start="26"', ["Z", "AA"]],
  ['type="a" start="26"', ["z", "aa"]],
  ['type="I" start="9"', ["IX", "X"]]
] as const) {
  test(`HTML ordered list ${attributes} preserves PDF markers and source bytes`, async () => {
    const input = new TextEncoder().encode(`<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><ol ${attributes}><li>Alpha</li><li>Beta</li></ol></body></html>`);
    const filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/list.html", input);
    const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/list.html"], {
      filesystem,
      stdout: { async write() {} },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(await readFuseFile(filesystem, "/output/list.pdf"));
    assert.deepEqual(pdf.extractPages({ mode: "raw" }).flatMap(page => page.blocks.flatMap(block => block.lines.map(line => line.text))), [`${markers[0]}. Alpha`, `${markers[1]}. Beta`]);
    assert.deepEqual(await readFuseFile(filesystem, "/list.html"), input);
  });
}

test("nested HTML lists retain independent counter styles and restart sibling lists", () => {
  const blocks = parseHtmlBlocks('<ol type="I" start="4"><li>Parent<ol type="a" start="26"><li>Child<li>Next</ol><li>Parent next<ul><li>Bullet</ul><ol><li>Decimal</ol></ol><ol type="a"><li>Restart</ol>');
  assert.deepEqual(blocks.map(block => block.text), ["IV. Parent", "z. Child", "aa. Next", "V. Parent next", "• Bullet", "1. Decimal", "a. Restart"]);
});
