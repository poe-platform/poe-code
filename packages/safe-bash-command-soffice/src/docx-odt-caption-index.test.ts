import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import references from "./fixtures/docx-odt-caption-index/expected.json" with {type: "json"};

const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:tab") return "\t";
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function structure(node: XmlElement): unknown {
  return {name: node.name, attributes: Object.fromEntries(node.attributes.map(attribute => [attribute.name, attribute.value])), children: node.children.map(structure), text: text(node)};
}

// Recorded LibreOffice WASM @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. All caption categories import as
// illustration indexes with linked tab/page templates, even with \\n or \\p.
for (const reference of references) it(`retains a caption index and its original cache: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-caption-index/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    const root = parseXml(decode(readZipArchiveEntries(await readFuseFile(fs, "/source.odt")).get("content.xml")), {retainContent: true});
    const nodes = [...elements(root)];
    assert.deepEqual(nodes.filter(node => node.name === "text:p" || node.name === "text:h").map(text), reference.paragraphs);
    const indexes = nodes.filter(node => node.name === "text:illustration-index").map(index => ({
      source: structure(index.children.find(node => node.name === "text:illustration-index-source")!),
      paragraphs: [...elements(index)].filter(node => node.name === "text:p").map(text),
      protected: attr(index, "text:protected")
    }));
    assert.deepEqual(indexes, reference.indexes);
    assert.equal(nodes.filter(node => node.name === "text:table-of-content" || node.name === "text:table-index").length, 0);
  } finally {await fs.destroy();}
});

const run = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
const paragraph = (value: string) => `<w:p>${value}</w:p>`;
const marker = (value: string) => `<w:r><w:fldChar w:fldCharType="${value}"/></w:r>`;
const instruction = (value: string) => `<w:r><w:instrText>${value}</w:instrText></w:r>`;
function document(body: string) {
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
}

it("preserves caption cache formatting and keeps titles, nested fields and neighboring indexes separate", async () => {
  const title = paragraph(run("Figures"));
  const entries = paragraph(marker("begin") + instruction(" TO") + instruction('C \\c &quot;Custom &amp; Diagrams&quot; \\p &quot; ... &quot; ')
    + marker("separate") + '<w:r><w:rPr><w:i/><w:color w:val="123456"/></w:rPr><w:t>Stale Alpha</w:t><w:tab/></w:r>'
    + marker("begin") + instruction("PAGE") + marker("separate") + run("7") + marker("end"))
    + paragraph(run("Stale Beta ... 9") + marker("end"));
  const caption = `<w:sdt><w:sdtContent>${title}${entries}</w:sdtContent></w:sdt>`;
  const toc = paragraph(marker("begin") + instruction("TOC") + marker("separate") + run("Contents") + marker("end"));
  const body = caption + paragraph(run("Between")) + toc + caption + paragraph(run("After"));
  const files = new Map([["/source.docx", document(body)], ["/opaque.docx", document(body.replaceAll('C \\c', 'X \\c'))]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx", "/opaque.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = readZipArchiveEntries(files.get("/source.odt")!), control = readZipArchiveEntries(files.get("/opaque.odt")!);
  const nodes = [...elements(parseXml(decode(output.get("content.xml")), {retainContent: true}))];
  const plain = [...elements(parseXml(decode(control.get("content.xml")), {retainContent: true}))];
  const indexes = nodes.filter(node => node.name === "text:illustration-index");
  assert.equal(indexes.length, 2);
  assert.equal(new Set(indexes.map(node => attr(node, "text:name"))).size, 2);
  for (const index of indexes) {
    assert.deepEqual(index.children.map(node => node.name), ["text:illustration-index-source", "text:index-body"]);
    assert.equal(attr(index.children[0]!, "text:caption-sequence-name"), "Custom & Diagrams");
    assert.deepEqual([...elements(index)].filter(node => node.name === "text:p").map(text), ["Stale Alpha\t7", "Stale Beta ... 9"]);
    assert.equal(text(index.children[0]!.children[0]!), "");
  }
  assert.equal(nodes.filter(node => node.name === "text:table-of-content").length, 1);
  assert.deepEqual(nodes.filter(node => node.name === "text:p").map(structure), plain.filter(node => node.name === "text:p").map(structure));
  assert.deepEqual(nodes.filter(node => node.name === "office:automatic-styles").map(structure), plain.filter(node => node.name === "office:automatic-styles").map(structure));
  const styles = [...elements(parseXml(decode(output.get("styles.xml"))))];
  assert.equal(styles.filter(node => node.name === "style:style" && attr(node, "style:name") === "Index_20_Link").length, 1);
  for (const [name, bytes] of output) if (name !== "content.xml" && name !== "styles.xml") assert.deepEqual(bytes, control.get(name), name);
});

it("keeps malformed and incomplete caption fields as ordinary cached paragraphs", async () => {
  const unsupported = ['TOC \\c', 'TOC \\c &quot;&quot;', 'TOC \\c &quot;Unclosed', 'TOC \\c &quot;Figure&quot; \\x',
    'TOC \\c &quot;Figure&quot; \\c &quot;Table&quot;', 'TOC \\c &quot;Figure&quot; \\p', 'TOC \\c &quot;' + 'x'.repeat(257) + '&quot;'];
  const body = unsupported.map(value => paragraph(marker("begin") + instruction(value) + marker("separate") + run("Cache") + marker("end"))).join("")
    + paragraph(marker("begin") + instruction('TOC \\c &quot;Figure&quot;') + run("No separator") + marker("end"))
    + paragraph(marker("begin") + instruction('TOC \\c &quot;Figure&quot;') + marker("separate") + run("Incomplete"));
  const files = new Map([["/source.docx", document(body)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml")), {retainContent: true}))];
  assert.equal(nodes.filter(node => node.name === "text:illustration-index" || node.name === "text:table-of-content").length, 0);
  assert.deepEqual(nodes.filter(node => node.name === "text:p").map(text).filter(Boolean), [...unsupported.map(() => "Cache"), "No separator", "Incomplete"]);
});
