import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import references from "./fixtures/docx-odt-toc/expected.json" with {type: "json"};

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
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. The importer uses link
// templates on all ten levels even without \\h. Cache refresh is not implied.
for (const reference of references) it(`retains an editable TOC and its original cache: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-toc/${reference.name}.docx`, import.meta.url)));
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
    const indexes = nodes.filter(node => node.name === "text:table-of-content").map(index => ({
      source: structure(index.children.find(node => node.name === "text:table-of-content-source")!),
      title: [...elements(index)].filter(node => node.name === "text:index-title").flatMap(node => node.children.map(text)),
      paragraphs: [...elements(index)].filter(node => node.name === "text:p").map(text),
      protected: attr(index, "text:protected")
    }));
    assert.deepEqual(indexes, reference.indexes);
  } finally {await fs.destroy();}
});

const encode = (value: string) => new TextEncoder().encode(value);
const run = (value: string) => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
const paragraph = (value: string) => `<w:p>${value}</w:p>`;
const marker = (value: string) => `<w:r><w:fldChar w:fldCharType="${value}"/></w:r>`;
const instruction = (value: string) => `<w:r><w:instrText>${value}</w:instrText></w:r>`;
function document(body: string) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
}

it("keeps separate indexes, split instructions, nested cache fields, styles and surrounding fields", async () => {
  const title = paragraph('<w:r><w:rPr><w:b/></w:rPr><w:t>Contents</w:t></w:r>');
  const cache = paragraph(marker("begin") + instruction(" TO") + instruction('C \\f \\o &quot;1-2&quot; ')
    + marker("separate") + '<w:r><w:rPr><w:i/><w:color w:val="123456"/></w:rPr><w:t>Stale Alpha</w:t><w:tab/></w:r>'
    + marker("begin") + instruction("PAGEREF Alpha") + marker("separate") + run("7") + marker("end") + marker("end"));
  const index = `<w:sdt><w:sdtContent>${title}${cache}</w:sdtContent></w:sdt>`;
  const after = paragraph(run("After ") + marker("begin") + instruction("TITLE") + marker("separate") + run("Document title") + marker("end"));
  const input = document(index + after + index), opaque = document((index + after + index).replaceAll('C \\f', 'X \\f'));
  const files = new Map([["/index.docx", input], ["/opaque.docx", opaque]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/index.docx", "/opaque.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const read = (name: string) => parseXml(decode(readZipArchiveEntries(files.get(name)!).get("content.xml")), {retainContent: true});
  const root = read("/index.odt"), control = read("/opaque.odt"), nodes = [...elements(root)];
  assert.equal(nodes.filter(node => node.name === "text:table-of-content").length, 2);
  assert.equal(new Set(nodes.filter(node => node.name === "text:table-of-content").map(node => attr(node, "text:name"))).size, 2);
  assert.deepEqual(nodes.filter(node => node.name === "text:p").map(structure), [...elements(control)].filter(node => node.name === "text:p").map(structure));
  assert.deepEqual(nodes.filter(node => node.name === "text:p").map(text), ["Contents", "Stale Alpha\t7", "After Document title", "Contents", "Stale Alpha\t7"]);
  assert.equal(nodes.filter(node => node.name === "text:title").length, 1);
});

it("leaves incomplete, oversized and unsupported fields as ordinary cached paragraphs", async () => {
  const unsupported = ['INDEX', 'TOC \\c &quot;Figure&quot;', 'TOC \\o &quot;2-3&quot;', 'TOC ' + 'x'.repeat(257)];
  const body = unsupported.map(value => paragraph(marker("begin") + instruction(value) + marker("separate") + run("Cache") + marker("end"))).join("")
    + paragraph(marker("begin") + instruction('TOC \\o &quot;1-2&quot;') + marker("separate") + run("Incomplete"));
  const files = new Map([["/source.docx", document(body)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const root = parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml")), {retainContent: true});
  assert.equal([...elements(root)].filter(node => node.name === "text:table-of-content").length, 0);
  assert.deepEqual([...elements(root)].filter(node => node.name === "text:p").map(text), [...unsupported.map(() => "Cache"), "Incomplete"]);
});

it("streams large TOC titles and stale caches through bounded storage", async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    assert.ok(size <= 65536, `unbounded read: ${size}`);
    return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const title = "Contents é🙂".repeat(1000), cache = "Stale é🙂".repeat(2000) + " 7";
  const body = `<w:sdt><w:sdtContent>${paragraph(run(title))}${paragraph(marker("begin") + instruction('TOC \\f \\o &quot;1-2&quot;') + marker("separate") + run(cache) + marker("end"))}</w:sdtContent></w:sdt>`;
  const input = document(body), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  const root = parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml")), {retainContent: true});
  const nodes = [...elements(root)];
  assert.equal(nodes.filter(node => node.name === "text:table-of-content").length, 1);
  assert.deepEqual(nodes.filter(node => node.name === "text:p").map(text), [title, cache]);
  assert.equal(text(nodes.find(node => node.name === "text:index-title-template")!), title);
});
