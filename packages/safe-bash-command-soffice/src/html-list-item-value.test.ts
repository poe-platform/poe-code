import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { parseHtmlBlocks } from "./html.js";
import { runSofficeFileCli } from "./index.js";

for (const [attribute, expected] of [
  ["", ["1. Alpha", "2. Beta", "3. Gamma"]],
  [' value="7"', ["1. Alpha", "7. Beta", "8. Gamma"]]
] as const) {
  test(`HTML list item${attribute || " default"} preserves PDF numbering and source bytes`, async () => {
    const input = new TextEncoder().encode(`<ol><li>Alpha</li><li${attribute}>Beta</li><li>Gamma</li></ol>`);
    const filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/list.html", input);
    const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/list.html"], {
      filesystem,
      stdout: { async write() {} },
      stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(await readFuseFile(filesystem, "/output/list.pdf"));
    assert.deepEqual(pdf.extractPages({ mode: "raw" }).flatMap(page => page.blocks.flatMap(block => block.lines.map(line => line.text))), expected);
    assert.deepEqual(await readFuseFile(filesystem, "/list.html"), input);
  });
}

test("HTML list item values affect only their own ordered list counter", () => {
  const blocks = parseHtmlBlocks('<ol><li>Alpha<li value="7">Beta<ol><li value="12">Child<li>Other</ol><li>Gamma</ol><ol><li>Restart</ol>');
  assert.deepEqual(blocks.map(block => block.text), ["1. Alpha", "7. Beta", "12. Child", "13. Other", "8. Gamma", "1. Restart"]);
});

test("HTML invalid list item values and unordered list values preserve ordinary numbering", () => {
  const blocks = parseHtmlBlocks('<ol><li>Alpha<li value="invalid">Beta<li value="">Gamma</ol><ul><li value="7">Bullet<li>Other</ul>');
  assert.deepEqual(blocks.map(block => block.text), ["1. Alpha", "2. Beta", "3. Gamma", "• Bullet", "• Other"]);
});
