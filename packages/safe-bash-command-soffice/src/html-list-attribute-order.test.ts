import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseHtmlBlocks} from "./html.js";
import {runSofficeFileCli} from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2 WASM labels; TXT indentation
// is a separate behavior. Attribute order can discard an uncommitted START.
for (const [attributes, labels] of [
  ['type="1" start="25"', ["1", "2", "3"]],
  ['start="25" type="1"', ["25", "26", "27"]],
  ['type="unknown" start="25"', ["1", "2", "3"]],
  ['start="25" type="unknown"', ["25", "26", "27"]],
  ['type="a" start="25"', ["y", "z", "aa"]],
  ['start="25" type="a"', ["y", "z", "aa"]],
  ['start="25"', ["25", "26", "27"]],
  ['start="0"', ["0", "1", "2"]],
  ['type="1" start="0"', ["1", "2", "3"]],
  ['start="0" type="1"', ["0", "1", "2"]]
] as const) {
  test(`HTML ordered-list attribute precedence: ${attributes}`, () => {
    const source = `<ol ${attributes}><li>Alpha</li><li>Beta</li><li>Gamma</li></ol>`;
    assert.deepEqual(parseHtmlBlocks(source).map(block => block.text),
      ["Alpha", "Beta", "Gamma"].map((text, i) => `${labels[i]}. ${text}`));
  });
}

test("discarded list starts preserve explicit item values and established nested levels", () => {
  const source = '<ol type="1" start="25"><li value="7">Alpha</li><li>Beta</li></ol>' +
    '<ol><li>Parent<ol><li>Child</li></ol><ol type="1" start="25"><li>Restart</li></ol></li></ol>';
  assert.deepEqual(parseHtmlBlocks(source).map(block => block.text),
    ["7. Alpha", "8. Beta", "1. Parent", "1. Child", "25. Restart"]);
});

const source = '<p>Before</p><ol type="1" start="25"><li>Alpha</li><li>Beta</li></ol>' +
  '<ol start="0" type="1"><li>Gamma</li></ol><p>After</p>';

test("editable HTML imports use the committed list starts", () => {
  const docx = parseHtmlBlocks(source, false, undefined, undefined, true);
  assert.deepEqual(docx.filter(block => block.list).map(block => block.list!.number), [1, 2, 0]);
  const odt = parseHtmlBlocks(source, false, undefined, undefined, "odt");
  assert.deepEqual(odt.flatMap(block => block.htmlListItems ?? []).map(item => item.start), [1, 1, 0]);
});

test("PDF and TXT honor attribute precedence and preserve visible content and source bytes", async () => {
  const filesystem = createMemoryFuseFileSystem(), input = new TextEncoder().encode(source);
  await writeFuseFile(filesystem, "/list.html", input);
  for (const format of ["pdf", "txt"]) {
    const result = await runSofficeFileCli(["--headless", "--convert-to", format, "--outdir", "/output", "/list.html"], {
      filesystem, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    const output = await readFuseFile(filesystem, `/output/list.${format}`);
    const lines = format === "pdf" ? PdfDocument.load(output).extractPages({mode: "raw"}).flatMap(page => page.blocks.flatMap(block => block.lines.map(line => line.text)))
      : new TextDecoder().decode(output).trim().split("\n").map(line => line.trim());
    assert.deepEqual(lines, ["Before", "1. Alpha", "2. Beta", "0. Gamma", "After"]);
    assert.deepEqual(await readFuseFile(filesystem, "/list.html"), input);
  }
});
