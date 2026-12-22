import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import references from "./fixtures/docx-odt-index/expected.json" with {type: "json"};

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
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Writer normalizes entry
// separators to tabs without refreshing the saved cache.
for (const reference of references.cases) it(`retains an editable alphabetical index and its original cache: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-index/${reference.name}.docx`, import.meta.url)));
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
    const indexes = nodes.filter(node => node.name === "text:alphabetical-index").map(index => ({
      source: structure(index.children.find(node => node.name === "text:alphabetical-index-source")!),
      paragraphs: [...elements(index)].filter(node => node.name === "text:p").map(text),
      protected: attr(index, "text:protected")
    }));
    assert.deepEqual(indexes, reference.indexes.map(({sourceAttributes, ...index}) => ({
      ...index, source: {...references.sourceTemplate, attributes: sourceAttributes}
    })));
    const resave = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "docx", "--outdir", "/resave", "/source.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(resave.exitCode, 0, diagnostic);
    const saved = parseXml(decode(readZipArchiveEntries(await readFuseFile(fs, "/resave/source.docx")).get("word/document.xml")));
    assert.deepEqual([...elements(saved)].filter(node => node.name === "w:instrText").map(node => node.text.trim()), reference.resaveInstructions);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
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

it("keeps index ranges separate from titles, nested page fields, TOCs and surrounding paragraphs", async () => {
  const title = paragraph(run("Index heading"));
  const entries = paragraph(marker("begin") + instruction(" IN") + instruction('DEX \\h &quot;A&quot; \\r \\e &quot;, &quot; ')
    + marker("separate") + '<w:r><w:rPr><w:i/><w:color w:val="123456"/></w:rPr><w:t>Stale Apple</w:t><w:tab/></w:r>'
    + marker("begin") + instruction("PAGEREF Apple") + marker("separate") + run("7") + marker("end"))
    + paragraph(run("Stale Banana, 9") + marker("end"));
  const index = `<w:sdt><w:sdtContent>${title}${entries}</w:sdtContent></w:sdt>`;
  const toc = paragraph(marker("begin") + instruction('TOC \\o &quot;1-2&quot;') + marker("separate") + run("Contents cache") + marker("end"));
  const body = index + paragraph(run("Between")) + toc + index + paragraph(run("After"));
  const files = new Map([["/index.docx", document(body)], ["/opaque.docx", document(body.replaceAll("DEX ", "DEZ "))]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/index.docx", "/opaque.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = readZipArchiveEntries(files.get("/index.odt")!), control = readZipArchiveEntries(files.get("/opaque.odt")!);
  const nodes = [...elements(parseXml(decode(output.get("content.xml")), {retainContent: true}))];
  const plain = [...elements(parseXml(decode(control.get("content.xml")), {retainContent: true}))];
  const indexes = nodes.filter(node => node.name === "text:alphabetical-index");
  assert.equal(indexes.length, 2);
  assert.equal(new Set(indexes.map(node => attr(node, "text:name"))).size, 2);
  for (const index of indexes) {
    assert.deepEqual([...elements(index)].filter(node => node.name === "text:p").map(text), ["Stale Apple\t7", "Stale Banana, 9"]);
    const source = index.children.find(node => node.name === "text:alphabetical-index-source")!;
    assert.equal(attr(source, "text:alphabetical-separators"), "true");
    assert.equal(attr(source, "text:comma-separated"), "true");
  }
  assert.equal(nodes.filter(node => node.name === "text:table-of-content").length, 1);
  assert.deepEqual(nodes.filter(node => node.name === "text:p").map(structure), plain.filter(node => node.name === "text:p").map(structure));
  for (const [name, bytes] of output) if (name !== "content.xml" && name !== "styles.xml") assert.deepEqual(bytes, control.get(name), name);
});

it("leaves malformed, unsupported and unfinished INDEX fields as cached paragraphs", async () => {
  const unsupported = ['INDEX \\f &quot;Custom&quot;', 'INDEX \\c &quot;2&quot;', 'INDEX \\h &quot;Unclosed', 'INDEX \\e missing', 'INDEX ' + 'x'.repeat(257)];
  const body = unsupported.map(value => paragraph(marker("begin") + instruction(value) + marker("separate") + run("Cache") + marker("end"))).join("")
    + paragraph(marker("begin") + instruction("INDEX") + marker("separate") + run("Incomplete"));
  const files = new Map([["/source.docx", document(body)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml")), {retainContent: true}))];
  assert.equal(nodes.filter(node => node.name === "text:alphabetical-index").length, 0);
  assert.deepEqual(nodes.filter(node => node.name === "text:p").map(text), [...unsupported.map(() => "Cache"), "Incomplete"]);
});

it("streams large stale INDEX caches without collecting their text", async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    assert.ok(size <= 65536, `unbounded read: ${size}`);
    return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const cache = "Stale é🙂".repeat(2000) + " 7";
  const input = document(paragraph(marker("begin") + instruction("INDEX") + marker("separate") + run(cache) + marker("end")));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml")), {retainContent: true}))];
  assert.equal(nodes.filter(node => node.name === "text:alphabetical-index").length, 1);
  assert.deepEqual(nodes.filter(node => node.name === "text:p").map(text), [cache]);
});
