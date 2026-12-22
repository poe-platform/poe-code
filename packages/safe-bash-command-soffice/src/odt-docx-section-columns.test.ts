import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odt-section-columns/docx-reference.json" with {type: "json"};

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attributes = (node?: XmlElement) => Object.fromEntries(node?.attributes.map(a => [a.localName, a.value]) ?? []);

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports. Its DOCX exporter
// balances both correctly namespaced dont-balance controls; no live oracle runs.
for (const sample of recorded) it(`retains body section columns (${sample.file})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-section-columns/${sample.file}`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
    const document = parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml")));
    const nodes = [...elements(document)], sections = nodes.filter(n => n.localName === "sectPr");
    assert.equal(sections.length, sample.sections.length);
    for (const [index, section] of sections.entries()) {
      const expected = sample.sections[index]!;
      const type = attributes(section.children.find(n => n.localName === "type")).val ?? "nextPage";
      assert.equal(type, expected.type.val);
      assert.deepEqual(attributes(section.children.find(n => n.localName === "cols")), expected.cols ?? {});
      assert.deepEqual(attributes(section.children.find(n => n.localName === "pgSz")), expected.pgSz);
      const margins = attributes(section.children.find(n => n.localName === "pgMar"));
      for (const side of ["top", "bottom", "left", "right"] as const) assert.equal(margins[side], expected.pgMar[side]);
    }
    const paragraphs = nodes.filter(n => n.localName === "p");
    const text = (p: XmlElement) => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("");
    const source = parseXml(new TextDecoder().decode(readZipArchiveEntries(input).get("content.xml")));
    assert.deepEqual(paragraphs.map(text).filter(Boolean), [...elements(source)].filter(n => n.localName === "p").map(n => n.text));
    if (sections.length === 3) {
      assert.equal(paragraphs.length, 22);
      assert.deepEqual(paragraphs.flatMap((p, index) => [...elements(p)].some(n => n.localName === "sectPr") ? [index] : []), [1, 20]);
      assert.equal(text(paragraphs[0]!), "BEFORE section.");
      assert.equal(text(paragraphs[21]!), "AFTER section.");
    } else assert.equal(paragraphs.length, 20);
    for (const run of nodes.filter(n => n.localName === "r")) {
      const properties = run.children.find(n => n.localName === "rPr")!.children;
      assert.equal(attributes(properties.find(n => n.localName === "rFonts")).ascii, "Arial");
      assert.equal(attributes(properties.find(n => n.localName === "sz")).val, "24");
    }
  } finally {await fs.destroy();}
});

it("restores inherited, nested and page columns with headers and tables", async () => {
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode('<office:document-content><office:automatic-styles><style:style style:name="Child" style:family="section" style:parent-style-name="Parent"/><style:style style:name="Single" style:family="section"><style:section-properties><style:columns fo:column-count="1"/></style:section-properties></style:style></office:automatic-styles><office:body><office:text><text:p>Before</text:p><text:section text:style-name="Child"><text:p>Outer</text:p><text:section text:style-name="Single"><text:p>Inner</text:p></text:section><text:p>Outer again</text:p><table:table><table:table-row><table:table-cell><text:p>Cell</text:p></table:table-cell></table:table-row></table:table></text:section><text:p>After</text:p><text:section text:style-name="Child"/></office:text></office:body></office:document-content>'),
    "styles.xml": new TextEncoder().encode('<office:document-styles><office:styles><style:style style:name="Parent" style:family="section"><style:section-properties><style:columns fo:column-count="2" fo:column-gap="12pt"/></style:section-properties></style:style></office:styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="54pt"><style:columns fo:column-count="3" fo:column-gap="36pt"/></style:page-layout-properties></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="Page"><style:header><text:p>Header</text:p></style:header></style:master-page></office:master-styles></office:document-styles>')
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem: fs,
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    const entries = readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
    const nodes = [...elements(parseXml(new TextDecoder().decode(entries.get("word/document.xml"))))];
    const sections = nodes.filter(n => n.localName === "sectPr");
    assert.deepEqual(sections.map(s => attributes(s.children.find(n => n.localName === "cols"))), [
      {num: "3", space: "720", equalWidth: "true", sep: "false"},
      {num: "2", space: "240", equalWidth: "true", sep: "false"}, {},
      {num: "2", space: "240", equalWidth: "true", sep: "false"},
      {num: "3", space: "720", equalWidth: "true", sep: "false"}
    ]);
    for (const [index, section] of sections.entries()) {
      assert.deepEqual(section.children.map(n => n.localName), ["headerReference", ...(index ? ["type"] : []), "pgSz", "pgMar", ...(index === 2 ? [] : ["cols"])]);
      assert.equal(attributes(section.children.find(n => n.localName === "headerReference")).id, "header");
    }
    assert.deepEqual(nodes.filter(n => n.localName === "t").map(n => n.text), ["Before", "Outer", "Inner", "Outer again", "Cell", "After"]);
    assert.equal(nodes.filter(n => n.localName === "tbl").length, 1);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  } finally {await fs.destroy();}
});
