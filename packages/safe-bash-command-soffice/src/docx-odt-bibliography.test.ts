import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import references from "./fixtures/docx-odt-bibliography/expected.json" with {type: "json"};

const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:tab") return "\t";
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function structure(node: XmlElement): unknown {
  return {name: node.name, attributes: Object.fromEntries(node.attributes.filter(attribute => !attribute.name.startsWith("xmlns")).map(attribute => [attribute.name, attribute.value])), children: node.children.map(structure), text: text(node)};
}

// Recorded LibreOffice WASM @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Writer retains cached entries
// and imports default bibliography templates without refreshing the list.
for (const reference of references.cases) it(`retains an editable bibliography and its original cache: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-bibliography/${reference.name}.docx`, import.meta.url)));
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
    const indexes = nodes.filter(node => node.name === "text:bibliography").map(index => ({
      source: structure(index.children.find(node => node.name === "text:bibliography-source")!),
      paragraphs: [...elements(index)].filter(node => node.name === "text:p").map(text),
      protected: attr(index, "text:protected")
    }));
    assert.deepEqual(indexes, reference.indexes.map(index => ({...index, source: structure(parseXml(references.sourceTemplate, {retainContent: true}))})));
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

it("keeps bibliography ownership separate from titles, nested fields and neighboring indexes", async () => {
  const title = paragraph(run("References"));
  const entries = paragraph(marker("begin") + instruction(" BIBLIO") + instruction("GRAPHY ") + marker("separate")
    + '<w:r><w:rPr><w:i/><w:color w:val="123456"/></w:rPr><w:t>Stale Author</w:t><w:tab/></w:r>'
    + marker("begin") + instruction("PAGE") + marker("separate") + run("7") + marker("end"))
    + paragraph(run("Stale Book. 1999") + marker("end"));
  const bibliography = `<w:sdt><w:sdtContent>${title}${entries}</w:sdtContent></w:sdt>`;
  const toc = paragraph(marker("begin") + instruction("TOC") + marker("separate") + run("Contents cache") + marker("end"));
  const index = paragraph(marker("begin") + instruction("INDEX") + marker("separate") + run("Index cache") + marker("end"));
  const body = bibliography + paragraph(run("Between")) + toc + index + bibliography + paragraph(run("After"));
  const files = new Map([["/source.docx", document(body)], ["/opaque.docx", document(body.replaceAll("GRAPHY ", "GRAPHZ "))]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx", "/opaque.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = readZipArchiveEntries(files.get("/source.odt")!), control = readZipArchiveEntries(files.get("/opaque.odt")!);
  const nodes = [...elements(parseXml(decode(output.get("content.xml")), {retainContent: true}))];
  const plain = [...elements(parseXml(decode(control.get("content.xml")), {retainContent: true}))];
  const bibliographies = nodes.filter(node => node.name === "text:bibliography");
  assert.equal(bibliographies.length, 2);
  assert.equal(new Set(bibliographies.map(node => attr(node, "text:name"))).size, 2);
  for (const bibliography of bibliographies) {
    assert.deepEqual(bibliography.children.map(node => node.name), ["text:bibliography-source", "text:index-body"]);
    assert.deepEqual([...elements(bibliography)].filter(node => node.name === "text:p").map(text), ["Stale Author\t7", "Stale Book. 1999"]);
    assert.equal(text(bibliography.children[0]!.children[0]!), "");
  }
  assert.equal(nodes.filter(node => node.name === "text:table-of-content").length, 1);
  assert.equal(nodes.filter(node => node.name === "text:alphabetical-index").length, 1);
  assert.deepEqual(nodes.filter(node => node.name === "text:p").map(structure), plain.filter(node => node.name === "text:p").map(structure));
  assert.deepEqual(nodes.filter(node => node.name === "office:automatic-styles").map(structure), plain.filter(node => node.name === "office:automatic-styles").map(structure));
  for (const [name, bytes] of output) if (name !== "content.xml" && name !== "styles.xml") assert.deepEqual(bytes, control.get(name), name);
});

it("keeps unsupported and incomplete bibliography fields as cached paragraphs", async () => {
  const unsupported = ['BIBLIOGRAPHY \\x', 'BIBLIOGRAPHY ' + 'x'.repeat(257), 'BIBLIOGRAPHZ'];
  const body = unsupported.map(value => paragraph(marker("begin") + instruction(value) + marker("separate") + run("Cache") + marker("end"))).join("")
    + paragraph(marker("begin") + instruction("BIBLIOGRAPHY") + run("No separator") + marker("end"))
    + paragraph(marker("begin") + instruction("BIBLIOGRAPHY") + marker("separate") + run("Incomplete"));
  const files = new Map([["/source.docx", document(body)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml")), {retainContent: true}))];
  assert.equal(nodes.filter(node => node.name === "text:bibliography").length, 0);
  assert.deepEqual(nodes.filter(node => node.name === "text:p").map(text).filter(Boolean), [...unsupported.map(() => "Cache"), "No separator", "Incomplete"]);
});

it("streams large stale BIBLIOGRAPHY caches without collecting their text", async t => {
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
  const input = document(paragraph(marker("begin") + instruction("BIBLIOGRAPHY") + marker("separate") + run(cache) + marker("end")));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml")), {retainContent: true}))];
  assert.equal(nodes.filter(node => node.name === "text:bibliography").length, 1);
  assert.deepEqual(nodes.filter(node => node.name === "text:p").map(text), [cache]);
});
