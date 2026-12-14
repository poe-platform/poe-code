import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function inspect(output: Uint8Array) {
  const content = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml"))))];
  const properties = (node: XmlElement, kind: string) => content.find(style => style.localName === "style" && attr(style, "name") === attr(node, "style-name"))?.children.find(child => child.localName === kind);
  return {content, cells: content.filter(node => node.localName === "table-cell"), properties};
}

// Recorded @matbee/libreoffice-converter 2.7.2 ODT property-only proofs.
for (const size of [12, 24, 36]) it(`preserves ${size}pt empty cell paragraph marks through the command`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-cell-mark-size/odt-cell-para-props-empty-mark-${size}.docx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    const {content, cells, properties} = inspect(await readFuseFile(fs, "/source.odt"));
    assert.equal(cells.length, 8);
    assert.equal(attr(content.find(node => node.localName === "table-properties"), "width"), "240pt");
    for (const [index, cell] of cells.entries()) {
      for (const side of ["top", "right", "bottom", "left"]) assert.equal(attr(properties(cell, "table-cell-properties"), `padding-${side}`), "0pt");
      const paragraphs = cell.children.filter(node => node.localName === "p");
      assert.equal(attr(properties(paragraphs[1]!, "text-properties"), "font-size"), `${size}pt`);
      const label = `R${Math.floor(index / 2) + 1}C${index % 2 + 1}`;
      assert.deepEqual(paragraphs.map(p => [...elements(p)].map(node => node.text).join("")), [label, "", `${label}third`]);
      assert.deepEqual(paragraphs.map(p => attr(properties(p, "paragraph-properties"), "text-indent")), ["0pt", "0pt", "0pt"]);
    }
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

for (const position of [0, 1, 2]) it(`scopes empty paragraph mark sizes at position ${position + 1}, preserving unset neighbors`, async () => {
  const paragraph = (text: string, mark = "") => `<w:p><w:pPr>${mark}</w:pPr>${text ? `<w:r><w:t>${text}</w:t></w:r>` : ""}</w:p>`;
  const sizes = [undefined, 12, 24, 36];
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblCellMar><w:left w:w="140" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${sizes.map(size => `<w:tr><w:tc>${[0, 1, 2].map(p => paragraph(p === position ? "" : `p${p}`, p === position && size !== undefined ? `<w:rPr><w:sz w:val="${size * 2}"/></w:rPr>` : "")).join("")}</w:tc><w:tc>${paragraph("neighbor cell")}</w:tc></w:tr>`).join("")}</w:tbl>${paragraph("following body")}</w:body></w:document>`)});
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {content, cells, properties} = inspect(files.get("/source.odt")!);
  for (const [row, size] of sizes.entries()) {
    assert.deepEqual(cells[row * 2]!.children.map(p => attr(properties(p, "text-properties"), "font-size")), [0, 1, 2].map(p => p === position && size !== undefined ? `${size}pt` : undefined));
    assert.equal(attr(properties(cells[row * 2 + 1]!.children[0]!, "text-properties"), "font-size"), undefined);
  }
  for (const cell of cells) assert.equal(attr(properties(cell, "table-cell-properties"), "padding-left"), "7pt");
  assert.equal(attr(properties(content.filter(node => node.localName === "p").at(-1)!, "text-properties"), "font-size"), undefined);
  assert.deepEqual(input, original);
});

it("rejects a zero paragraph mark size without replacing existing output", async () => {
  const input = createStoredZipArchive({"word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:tc><w:p><w:pPr><w:rPr><w:sz w:val="0"/></w:rPr></w:pPr></w:p></w:tc></w:tr></w:tbl></w:body></w:document>')});
  const original = input.slice(), previous = encode("existing output"), files = new Map([["/source.docx", input], ["/source.odt", previous]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Invalid DOCX run size"));
  assert.deepEqual([...files], [["/source.docx", original], ["/source.odt", previous]]);
});
