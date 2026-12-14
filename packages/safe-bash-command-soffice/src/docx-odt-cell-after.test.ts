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
  const cells = content.filter(node => node.localName === "table-cell");
  return {content, cells, properties};
}

// Supplied controls and @matbee/libreoffice-converter 2.7.2 property-only
// proofs: 0, 6 and 18pt after, independently at first/middle/last position.
for (const [position, values] of [[0, [0, 360]], [1, [0, 120, 360]], [2, [0, 360]]] as const) for (const after of values) {
  it(`retains ${after / 20}pt after cell paragraph ${position} through the command`, async () => {
    const name = position === 1 ? `odt-cell-para-props-after-${after}` : `odt-cell-boundaries-after-p${position}-${after}`;
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-cell-after/${name}.docx`, import.meta.url)));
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
        assert.deepEqual(paragraphs.map(p => attr(properties(p), "margin-bottom")), [0, 1, 2].map(p => `${p === position ? after / 20 : 0}pt`));
        const label = `R${Math.floor(index / 2) + 1}C${index % 2 + 1}`;
        assert.deepEqual(paragraphs.map(p => [...elements(p)].map(node => node.text).join("")), [label, `${label}second`, `${label}third`]);
      }
      assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
    } finally {await fs.destroy();}
  });
}

it("keeps unset, explicit zero and inherited after spacing scoped to their paragraphs", async () => {
  const paragraph = (label: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${label}</w:t></w:r></w:p>`;
  const input = createStoredZipArchive({
    "word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Spaced"><w:pPr><w:spacing w:after="360"/></w:pPr></w:style></w:styles>'),
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc>${paragraph("unset")}${paragraph("inherited", '<w:pStyle w:val="Spaced"/>')}${paragraph("zero", '<w:pStyle w:val="Spaced"/><w:spacing w:after="0"/>')}${paragraph("neighbor")}</w:tc><w:tc>${paragraph("neighbor cell")}</w:tc></w:tr></w:tbl></w:body></w:document>`)
  });
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {cells, properties} = inspect(files.get("/source.odt")!);
  assert.deepEqual(cells[0]!.children.map(p => attr(properties(p), "margin-bottom")), [undefined, "18pt", "0pt", undefined]);
  assert.equal(attr(properties(cells[1]!.children[0]!), "margin-bottom"), undefined);
  assert.deepEqual(input, original);
});
