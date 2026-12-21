import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/odt-docx-page-columns/expected.json" with {type: "json"};

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attributes = (node?: XmlElement) => Object.fromEntries(node?.attributes.map(a => [a.localName, a.value]) ?? []);

// Exact inputs and section properties recorded with @matbee/libreoffice-converter
// 2.7.2 WASM. Cover each count/gap, single-column controls and three filled columns
// in Arial, Times New Roman and Courier New without running a reference tool.
for (const sample of recorded) it(`retains equal-width page columns (${sample.file})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-page-columns/${sample.file}`, import.meta.url)));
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
    assert.equal(sections.length, 1);
    const section = sections[0]!, columns = section.children.find(n => n.localName === "cols");
    if (!sample.columns.num) assert.equal(columns, undefined);
    else assert.deepEqual(attributes(columns), sample.columns);
    assert.deepEqual(attributes(section.children.find(n => n.localName === "pgSz")), sample.pageSize);
    const margins = attributes(section.children.find(n => n.localName === "pgMar"));
    assert.deepEqual(Object.fromEntries(["top", "bottom", "left", "right"].map(side => [side, margins[side]])), sample.margins);
    const source = parseXml(new TextDecoder().decode(readZipArchiveEntries(input).get("content.xml")));
    const paragraphs = nodes.filter(n => n.localName === "p");
    assert.equal(paragraphs.length, sample.paragraphs);
    assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("")),
      [...elements(source)].filter(n => n.localName === "p").map(n => n.text));
    for (const run of nodes.filter(n => n.localName === "r")) {
      const properties = run.children.find(n => n.localName === "rPr")!.children;
      assert.equal(attributes(properties.find(n => n.localName === "rFonts")).ascii, sample.family);
      assert.equal(attributes(properties.find(n => n.localName === "sz")).val, sample.size);
      assert.equal(attributes(properties.find(n => n.localName === "color")).val, sample.color);
    }
  } finally {await fs.destroy();}
});

it("retains columns alongside header, footer and page borders through the file API", async () => {
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode('<office:document-content><office:body><office:text><text:p>Body</text:p></office:text></office:body></office:document-content>'),
    "styles.xml": new TextEncoder().encode('<office:document-styles><office:automatic-styles><style:page-layout style:name="Layout"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="54pt" fo:border="1pt solid #3466A3"><style:columns fo:column-count="2" fo:column-gap="18pt"/></style:page-layout-properties></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="Layout"><style:header><text:p>Header</text:p></style:header><style:footer><text:p>Footer</text:p></style:footer></style:master-page></office:master-styles></office:document-styles>')
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    const entries = readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
    const document = parseXml(new TextDecoder().decode(entries.get("word/document.xml")));
    const section = [...elements(document)].find(n => n.localName === "sectPr")!;
    assert.deepEqual(section.children.map(n => n.localName), ["headerReference", "footerReference", "pgSz", "pgMar", "pgBorders", "cols"]);
    assert.deepEqual(attributes(section.children.find(n => n.localName === "cols")), {num: "2", space: "360", equalWidth: "true", sep: "false"});
    assert.deepEqual(section.children.find(n => n.localName === "pgBorders")!.children.map(n => attributes(n).color), Array(4).fill("3466A3"));
    for (const [kind, text] of [["header", "Header"], ["footer", "Footer"]]) {
      const story = parseXml(new TextDecoder().decode(entries.get(`word/${kind}1.xml`)));
      assert.equal([...elements(story)].filter(n => n.localName === "t").map(n => n.text).join(""), text);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
