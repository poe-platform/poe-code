import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries} from "./index.js";

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}

for (const [attributes, size, style, color] of [
  ['border="1"', 6, "double", "808080"],
  ['border="3" cellspacing="0" bordercolor="#336699"', 18, "single", "336699"],
  ['border="1" bordercolor="red"', 6, "double", "ff0000"],
  ['border="100"', 96, "double", "808080"],
  ["", 0, "", ""],
  ['border="0"', 0, "", ""],
] as const) test(`HTML table DOCX borders: ${attributes || "absent"}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = new TextEncoder().encode(`<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><table ${attributes}><tr><td>A</td><td>B</td></tr><tr><td>C</td><td>D</td></tr></table><table><tr><td>Plain</td></tr></table></body></html>`);
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "docx:Office Open XML Text", "--outdir", "/output", "/input.html"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    const entries = readZipArchiveEntries(await readFuseFile(fs, "/output/input.docx"));
    const nodes = [...elements(parseXml(new TextDecoder().decode(entries.get("word/document.xml"))))];
    const tables = nodes.filter(node => node.localName === "tbl");
    assert.equal(tables.length, 2);
    const rows = tables[0]!.children.filter(node => node.localName === "tr");
    assert.deepEqual(rows.map(row => [...elements(row)].filter(node => node.localName === "t").map(node => node.text)), [["A", "B"], ["C", "D"]]);
    for (const cell of rows.flatMap(row => row.children.filter(node => node.localName === "tc"))) {
      const borders = cell.children.find(node => node.localName === "tcPr")?.children.find(node => node.localName === "tcBorders")?.children ?? [];
      assert.deepEqual(borders.map(border => border.localName).sort(), size ? ["bottom", "left", "right", "top"] : []);
      for (const border of borders) {
        const attr = (name: string) => border.attributes.find(attribute => attribute.localName === name)?.value;
        assert.equal(attr("val"), style);
        assert.equal(attr("sz"), String(size));
        assert.equal(attr("color")?.toLowerCase(), color);
      }
    }
    assert.ok(![...elements(tables[1]!)].some(node => node.localName === "tcBorders" || node.localName === "tblBorders"));
    if (!size) assert.ok(!nodes.some(node => node.localName === "tcBorders" || node.localName === "tblBorders"));
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  } finally {await fs.destroy();}
});
