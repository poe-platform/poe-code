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
for (const [rule, line, property, expected] of [
  ["auto", 240, "line-height", "100%"],
  ["auto", 360, "line-height", "150%"],
  ["auto", 480, "line-height", "200%"],
  ["exact", 240, "line-height", "12pt"],
  ["exact", 480, "line-height", "24pt"],
  ["atLeast", 480, "line-height-at-least", "24pt"]
] as const) it(`preserves ${rule} ${line} cell paragraph line spacing through the command`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-cell-line/odt-cell-para-props-line-${rule}-${line}.docx`, import.meta.url)));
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
      assert.deepEqual(paragraphs.map(p => attr(properties(p), "line-height")), ["100%", property === "line-height" ? expected : undefined, "100%"]);
      assert.deepEqual(paragraphs.map(p => attr(properties(p), "line-height-at-least")), [undefined, property === "line-height-at-least" ? expected : undefined, undefined]);
      const label = `R${Math.floor(index / 2) + 1}C${index % 2 + 1}`;
      assert.deepEqual(paragraphs.map(p => [...elements(p)].map(node => node.text).join("")), [label, `${label}secondparagraphwrapsaroundthecolumnhere`, `${label}third`]);
    }
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

for (const position of [0, 1, 2]) for (const rule of ["auto", "exact", "atLeast"]) it(`scopes ${rule} spacing to paragraph ${position}, preserving inherited values and unset neighbors`, async () => {
  const paragraph = (label: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${label}</w:t></w:r></w:p>`;
  const input = createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Spaced"><w:pPr><w:spacing w:line="360" w:lineRule="${rule}"/></w:pPr></w:style></w:styles>`),
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${[undefined, 480].map(line => `<w:tr><w:tc>${[0, 1, 2].map(p => paragraph(`p${p}`, p === position ? `<w:pStyle w:val="Spaced"/>${line === undefined ? "" : `<w:spacing w:line="${line}"/>`}` : "")).join("")}</w:tc><w:tc>${paragraph("neighbor cell")}</w:tc></w:tr>`).join("")}</w:tbl>${paragraph("following body")}</w:body></w:document>`)
  });
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {content, cells, properties} = inspect(files.get("/source.odt")!);
  for (const [row, value] of [rule === "auto" ? "150%" : "18pt", rule === "auto" ? "200%" : "24pt"].entries()) {
    for (const name of ["line-height", "line-height-at-least"]) {
      const selected = name === (rule === "atLeast" ? "line-height-at-least" : "line-height");
      assert.deepEqual(cells[row * 2]!.children.map(p => attr(properties(p), name)), [0, 1, 2].map(p => p === position && selected ? value : undefined));
      assert.equal(attr(properties(cells[row * 2 + 1]!.children[0]!), name), undefined);
      assert.equal(attr(properties(content.filter(node => node.localName === "p").at(-1)!), name), undefined);
    }
  }
  assert.deepEqual(input, original);
});

for (const rule of ["auto", "exact", "atLeast"]) it(`rejects explicit zero ${rule} cell line spacing without replacing output`, async () => {
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:tc><w:p><w:pPr><w:spacing w:line="0" w:lineRule="${rule}"/></w:pPr><w:r><w:t>zero</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`)});
  const original = input.slice(), previous = encode("existing output"), files = new Map([["/source.docx", input], ["/source.odt", previous]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Invalid DOCX line spacing"));
  assert.deepEqual(input, original);
  assert.deepEqual([...files], [["/source.docx", original], ["/source.odt", previous]]);
});
