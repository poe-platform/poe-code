import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function inspect(output: Uint8Array) {
  const content = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml"))))];
  const properties = (node: XmlElement) => content.find(style => style.localName === "style" && attr(style, "name") === attr(node, "style-name"))!.children[0]!;
  return {content, cells: content.filter(node => node.localName === "table-cell"), properties};
}

// Recorded @matbee/libreoffice-converter 2.7.2 ODT property-only proofs.
for (const kind of ["firstLine", "hanging"] as const) for (const amount of [0, 360]) it(`preserves ${amount / 20}pt cell paragraph ${kind} indentation through the command`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-cell-first-indent/odt-cell-para-props-indent-${kind}-${amount}.docx`, import.meta.url)));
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
    assert.equal(attr(content.find(node => node.localName === "table-properties")!, "width"), "240pt");
    for (const [index, cell] of cells.entries()) {
      for (const side of ["top", "right", "bottom", "left"]) assert.equal(attr(properties(cell), `padding-${side}`), "0pt");
      const paragraphs = cell.children.filter(node => node.localName === "p");
      assert.deepEqual(paragraphs.map(p => attr(properties(p), "text-indent")), ["0pt", `${kind === "hanging" ? -amount / 20 : amount / 20}pt`, "0pt"]);
      const label = `R${Math.floor(index / 2) + 1}C${index % 2 + 1}`;
      assert.deepEqual(paragraphs.map(p => [...elements(p)].map(node => node.text).join("")), [label, `${label}secondparagraphwrapsaroundthecolumnhere`, `${label}third`]);
    }
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

for (const kind of ["firstLine", "hanging"] as const) for (const position of [0, 1, 2]) it(`scopes inherited and explicit zero ${kind} indentation to cell paragraph ${position + 1}`, async () => {
  const paragraph = (label: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${label}</w:t></w:r></w:p>`;
  const cases = [undefined, 0, 720];
  const input = createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Indented"><w:pPr><w:ind w:${kind}="360"/></w:pPr></w:style></w:styles>`),
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblCellMar><w:left w:w="140" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${cases.map(amount => `<w:tr><w:tc>${[0, 1, 2].map(p => paragraph(`p${p}`, p === position ? `<w:pStyle w:val="Indented"/>${amount === undefined ? "" : `<w:ind w:${kind}="${amount}"/>`}` : "")).join("")}</w:tc><w:tc>${paragraph("neighbor cell")}</w:tc></w:tr>`).join("")}</w:tbl>${paragraph("following body")}</w:body></w:document>`)
  });
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {content, cells, properties} = inspect(files.get("/source.odt")!);
  for (const [row, amount] of cases.entries()) {
    assert.deepEqual(cells[row * 2]!.children.map(p => attr(properties(p), "text-indent")), [0, 1, 2].map(p => `${p === position ? (amount ?? 360) / (kind === "hanging" ? -20 : 20) : 0}pt`));
    assert.equal(attr(properties(cells[row * 2 + 1]!.children[0]!), "text-indent"), "0pt");
  }
  for (const cell of cells) assert.equal(attr(properties(cell), "padding-left"), "7pt");
  // The body keeps its explicit zero instead of inheriting the cell indentation.
  assert.equal(attr(properties(content.filter(node => node.localName === "p").at(-1)!), "text-indent"), "0pt");
  assert.deepEqual(input, original);
});
