import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function inspect(output: Uint8Array) {
  const content = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml"))))];
  const properties = (node: XmlElement, kind: string) => content.find(style => style.localName === "style" && attr(style, "name") === attr(node, "style-name"))?.children.find(child => child.localName === kind);
  return {content, cells: content.filter(node => node.localName === "table-cell"), properties};
}

// Recorded @matbee/libreoffice-converter 2.7.2 property-only proofs retain
// all three families. Only Mono changes geometry without an explicit size.
for (const family of ["Sans", "Serif", "Mono"]) for (const size of [undefined, 12, 24]) {
  it(`preserves empty cell paragraph mark Liberation ${family}, size ${size ?? "unset"}`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-cell-mark-family/odt-cell-boundaries-font-${family}-${size ?? "None"}.docx`, import.meta.url)));
    const original = input.slice(), files = new Map([["/source.docx", input]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const {content, cells, properties} = inspect(files.get("/source.odt")!);
    assert.equal(cells.length, 8);
    assert.equal(attr(content.find(node => node.localName === "table-properties"), "width"), "240pt");
    for (const [index, cell] of cells.entries()) {
      for (const side of ["top", "right", "bottom", "left"]) assert.equal(attr(properties(cell, "table-cell-properties"), `padding-${side}`), "0pt");
      const paragraphs = cell.children.filter(node => node.localName === "p");
      assert.deepEqual(paragraphs.map(p => attr(properties(p, "text-properties"), "font-family")), ["Times New Roman", `Liberation ${family}`, "Times New Roman"]);
      assert.equal(attr(properties(paragraphs[1]!, "text-properties"), "font-size"), `${size ?? 11}pt`);
      assert.equal(paragraphs[1]!.children.length, 0, "empty mark does not gain a text run");
      const label = `R${Math.floor(index / 2) + 1}C${index % 2 + 1}`;
      assert.deepEqual(paragraphs.map(p => [...elements(p)].map(node => node.text).join("")), [label, "", `${label}third`]);
      for (const p of [paragraphs[0]!, paragraphs[2]!]) {
        const run = p.children.find(node => node.localName === "span")!;
        assert.equal(attr(properties(run, "text-properties"), "font-family"), "Times New Roman");
        assert.equal(attr(properties(run, "text-properties"), "font-size"), "12pt");
      }
    }
    assert.deepEqual(input, original);
    assert.deepEqual([...files.keys()], ["/source.docx", "/source.odt"]);
  });
}

for (const mode of ["file", "command"] as const) it(`retains the no-size Mono marker through ${mode}`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-cell-mark-family/odt-cell-boundaries-font-Mono-None.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const args = ["--headless", "--convert-to", "odt", "--outdir", "/", "/source.docx"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
    const result = mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
    });
    assert.equal(result.exitCode, 0);
    const {cells, properties} = inspect(await readFuseFile(fs, "/source.odt"));
    assert.equal(cells.length, 8);
    for (const cell of cells) assert.equal(attr(properties(cell.children[1]!, "text-properties"), "font-family"), "Liberation Mono");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

it("preserves unset neighboring families when only the marker has a family", async () => {
  const input = createStoredZipArchive({"word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:tc><w:p/><w:p><w:pPr><w:rPr><w:rFonts w:ascii="Liberation Mono"/></w:rPr></w:pPr></w:p><w:p/></w:tc><w:tc><w:p/></w:tc></w:tr></w:tbl></w:body></w:document>')});
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {cells, properties} = inspect(files.get("/source.odt")!);
  assert.deepEqual(cells.flatMap(cell => cell.children.map(p => attr(properties(p, "text-properties"), "font-family"))), [undefined, "Liberation Mono", undefined, undefined]);
  assert.ok(cells.every(cell => cell.children.every(p => p.children.length === 0)));
});
