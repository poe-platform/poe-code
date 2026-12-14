import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(value => value.localName === name)?.value;
// Recorded LibreOffice WASM 2.7.2 controls: table-level distance moves the
// legacy table even when the first cell explicitly resets its padding to zero.
for (const mode of ["None", "12", "14", "15"]) for (const margin of [0, 108, 360]) {
  it(`preserves legacy table distance: mode ${mode}, ${margin} twips`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-table-offset/odt-table-compat-left-${mode}-${margin}.docx`, import.meta.url)));
    const original = input.slice(), files = new Map([["/source.docx", input]]);
    const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(input, original);
    const nodes = [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml"))))];
    const table = nodes.find(node => node.localName === "table-properties")!;
    assert.equal(Number.parseFloat(attr(table, "margin-left") ?? "0"), mode === "15" || margin === 0 ? 0 : -margin / 20);
    assert.equal(attr(table, "width"), "240pt");
    assert.equal(nodes.filter(node => node.localName === "table").length, 1);
  });
}

for (const alignment of ["left", "center", "right"]) it(`preserves ${alignment} alignment and nested cell content`, async () => {
  const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const input = createStoredZipArchive({
    "word/settings.xml": new TextEncoder().encode(`<w:settings xmlns:w="${ns}"><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="14"/></w:compat></w:settings>`),
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${ns}"><w:body><w:tbl><w:tblPr><w:jc w:val="${alignment}"/><w:tblCellMar><w:left w:w="360"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcMar><w:left w:w="0"/></w:tcMar></w:tcPr><w:p><w:r><w:t>Outer</w:t></w:r></w:p><w:tbl><w:tblPr><w:tblCellMar><w:left w:w="720"/></w:tblCellMar></w:tblPr><w:tr><w:tc><w:p><w:r><w:t>Nested</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:tc></w:tr></w:tbl></w:body></w:document>`)
  });
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const nodes = [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml"))))];
  const tables = nodes.filter(node => node.localName === "table-properties");
  assert.equal(tables.length, 1); // The existing retained writer flattens nested cell paragraphs.
  assert.equal(attr(tables[0]!, "align"), alignment);
  assert.equal(Number.parseFloat(attr(tables[0]!, "margin-left") ?? "0"), alignment === "left" ? -18 : 0);
  assert.ok(nodes.some(node => node.text.includes("Nested")));
});

for (const route of ["file", "command"] as const) for (const failure of [undefined, "storage", "cancel", "limit"] as const) {
  it(`retains legacy offsets with bounded storage and atomic output: ${route}, ${failure ?? "success"}`, async t => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), error = new Error("cancel offset");
    const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-table-offset/odt-table-compat-left-None-360.docx", import.meta.url)));
    const sentinel = new TextEncoder().encode("previous"), decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
    const write = PagedStorage.prototype.write;
    let offsetWritten = false;
    t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
      assert.ok(bytes.length <= 16384);
      if (decode(bytes).includes('fo:margin-left="-18pt"')) {
        offsetWritten = true;
        if (failure === "storage") throw new Error("offset storage failure");
        if (failure === "cancel") controller.abort(error);
      }
      return write.call(this, position, bytes);
    });
    try {
      await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", sentinel);
      const args = ["--headless", "--convert-to", "odt", "/source.docx"];
      const stdout = {async write() {}}, stderr = {async write() {}};
      const limits = failure === "limit" ? {maxOutputBytes: 100} : {};
      const pending = route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, stdout, stderr}) : createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), stdout, stderr});
      if (failure === "cancel") await assert.rejects(Promise.resolve(pending), value => value === error);
      else if (failure === "limit") await assert.rejects(Promise.resolve(pending), RangeError);
      else assert.equal((await pending).exitCode, failure ? 1 : 0);
      assert.ok(offsetWritten);
      assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
      if (failure) assert.deepEqual(await readFuseFile(fs, "/source.odt"), sentinel);
      else {
        const content = decode(readZipArchiveEntries(await readFuseFile(fs, "/source.odt")).get("content.xml")!);
        assert.ok(content.includes('fo:margin-left="-18pt"'));
      }
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
    } finally {await fs.destroy();}
  });
}
