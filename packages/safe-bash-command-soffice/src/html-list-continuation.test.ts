import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseHtmlBlocks} from "./html.js";
import {runSofficeFileCli} from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2 WASM numbering controls.
// TXT indentation is tested separately; compare the labels and visible content.
const cases = [
  {name: "default", first: "", item: "", second: "", numbers: [1, 2, 3, 4]},
  {name: "first item value", first: "", item: 'value="7"', second: "", numbers: [7, 8, 9, 10]},
  {name: "first list start", first: 'start="5"', item: "", second: "", numbers: [5, 6, 1, 2]},
  {name: "explicit restart at one", first: "", item: "", second: 'start="1"', numbers: [1, 2, 1, 2]},
  {name: "explicit restart at seven", first: "", item: "", second: 'start="7"', numbers: [1, 2, 7, 8]}
];

for (const {name, first, item, second, numbers} of cases) {
  const source = `<p>Before</p><ol><li>Alpha<ol ${first}><li ${item}>ChildOne</li><li>ChildTwo</li></ol>` +
    `<ol ${second}><li>ChildThree</li><li>ChildFour</li></ol></li><li>Beta</li></ol><p>After</p>`;
  const expected = ["Before", "1. Alpha", ...["ChildOne", "ChildTwo", "ChildThree", "ChildFour"].map((text, i) => `${numbers[i]}. ${text}`), "2. Beta", "After"];

  test(`same-parent HTML lists: ${name}`, () => {
    assert.deepEqual(parseHtmlBlocks(source).map(block => block.text), expected);
    const docx = parseHtmlBlocks(source, false, undefined, undefined, true);
    assert.deepEqual(docx.filter(block => block.list?.level === 1).map(block => block.list!.number), numbers);
    const odt = parseHtmlBlocks(source, false, undefined, undefined, "odt");
    const children = odt.filter(block => block.htmlListItems?.length === 2).map(block => block.htmlListItems!.at(-1)!);
    assert.equal(children[0]!.id === children[2]!.id, second === "" && first === "");
    assert.equal(children[2]!.start, second === "" && first === "" ? numbers[0] : numbers[2]);
  });

  test(`PDF and TXT preserve same-parent ${name} numbering and source bytes`, async () => {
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
      assert.deepEqual(lines, expected);
      assert.deepEqual(await readFuseFile(filesystem, "/list.html"), input);
    }
  });
}

test("child continuation ends at the parent item and outer list boundaries", () => {
  const source = '<ol><li>Alpha<ol><li>One</li><li>Two</li></ol><ol><li>Three</li></ol></li>' +
    '<li>Beta<ol><li>Restart</li></ol></li></ol><ol><li>Gamma<ol><li>Restart again</li></ol></li></ol>';
  assert.deepEqual(parseHtmlBlocks(source).map(block => block.text), [
    "1. Alpha", "1. One", "2. Two", "3. Three", "2. Beta", "1. Restart", "1. Gamma", "1. Restart again"
  ]);
});
