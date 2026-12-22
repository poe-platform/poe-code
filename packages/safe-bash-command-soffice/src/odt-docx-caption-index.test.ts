import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import reference from "./fixtures/odt-docx-caption-index/reference.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
const text = (node: XmlElement) => [...elements(node)].filter(child => child.localName === "t").map(child => child.text).join("");
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-caption-index/${name}.odt`, import.meta.url)));
function retained(node: XmlElement): unknown {
  return {name: node.name, attributes: node.attributes, text: node.text,
    children: node.children.filter(child => !(child.localName === "r" && child.children.some(part => part.localName === "fldChar" || part.localName === "instrText"))).map(retained)};
}
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return readZipArchiveEntries(await readFuseFile(fs, "/output/input.docx"));
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM 2.7.2 exports: caption categories use TOC \\c,
// without an SDT or outline switches. Cached entries are never regenerated.
for (const expected of reference.cases) it(`retains caption-list fields: ${expected.name}`, async () => {
  const input = fixture(expected.name);
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
  const parts = await convert(input), nodes = [...elements(parseXml(decode(parts.get("word/document.xml"))))];
  const paragraphs = nodes.filter(node => node.localName === "p");
  assert.deepEqual(paragraphs.map(text), expected.paragraphs);
  assert.deepEqual(nodes.filter(node => node.localName === "instrText").map(node => node.text.trim()), expected.fields.map(field => field.trim()));
  assert.deepEqual(paragraphs.flatMap((paragraph, index) => [...elements(paragraph)].filter(node => node.localName === "fldChar").map(node => [index, attr(node, "w:fldCharType")])), expected.fields.length ? [[2, "begin"], [2, "separate"], [3, "end"]] : []);
  assert.ok(!nodes.some(node => node.localName === "sdt" || attr(node, "w:dirty") || attr(node, "w:fldLock")));
});

it("adds only field metadata while retaining all cached formatting and other ZIP members", async () => {
  const plain = await convert(fixture("caption-index-plain-cache")), index = await convert(fixture("caption-index-figures"));
  assert.deepEqual([...index.keys()], [...plain.keys()]);
  for (const [name, bytes] of index) {
    if (name === "word/document.xml") assert.deepEqual(retained(parseXml(decode(bytes))), retained(parseXml(decode(plain.get(name)))));
    else assert.deepEqual(bytes, plain.get(name), name);
  }
});

it("scopes separate caption lists and preserves styled entries and nested fields", async () => {
  const input = (wrapped: boolean) => createStoredZipArchive({"content.xml": encode(`
    <office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0">
    <office:automatic-styles><style:style style:name="Entry" style:family="paragraph"><style:paragraph-properties fo:margin-left="0.3in" fo:margin-bottom="6pt"/></style:style><style:style style:name="Emphasis" style:family="text"><style:text-properties fo:font-weight="bold" fo:font-style="italic" fo:color="#225588"/></style:style></office:automatic-styles>
    <office:body><office:text>
    ${["Figure", "Diagram"].map(category => `${wrapped ? `<text:illustration-index><text:illustration-index-source text:caption-sequence-name="${category}"><text:illustration-index-entry-template><text:index-entry-text/></text:illustration-index-entry-template></text:illustration-index-source><text:index-body><text:index-title>` : ""}<text:p>Title</text:p>${wrapped ? "</text:index-title>" : ""}<text:p text:style-name="Entry">Old <text:span text:style-name="Emphasis">cached entry</text:span> <text:title>Cached title</text:title></text:p>${wrapped ? "</text:index-body></text:illustration-index>" : ""}<text:p>Outside</text:p>`).join("")}
    <text:illustration-index/><text:table-index><text:table-index-source/><text:index-body/></text:table-index>
    </office:text></office:body></office:document-content>`)});
  const document = parseXml(decode((await convert(input(true))).get("word/document.xml"))), nodes = [...elements(document)];
  assert.deepEqual(nodes.filter(node => node.localName === "instrText").map(node => node.text.trim()), ['TOC \\c "Figure" \\n', 'TITLE', 'TOC \\c "Diagram" \\n', 'TITLE']);
  assert.deepEqual(nodes.filter(node => node.localName === "fldChar").map(node => attr(node, "w:fldCharType")), ["begin", "separate", "begin", "separate", "end", "end", "begin", "separate", "begin", "separate", "end", "end"]);
  assert.deepEqual(retained(document), retained(parseXml(decode((await convert(input(false))).get("word/document.xml")))));
});

it("streams escaped categories and respects caption page templates", async () => {
  const category = 'a'.repeat(2047) + '🚀 & " \\'.repeat(600);
  const xml = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  const quoted = category.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  const cases = [
    {template: '<text:index-entry-text/><text:index-entry-tab-stop/><text:index-entry-page-number/>', suffix: ""},
    {template: '<text:index-entry-text/><text:index-entry-page-number/>', suffix: ' \\p ""'},
    {template: '<text:index-entry-link-start/><text:index-entry-text/><text:index-entry-span>&quot;&amp; </text:index-entry-span><text:index-entry-page-number/><text:index-entry-link-end/>', suffix: ' \\p "\\"& " \\h'},
    {template: '<text:index-entry-text/>', suffix: ' \\n'}
  ];
  const input = createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text>
    ${cases.map(({template}) => `<text:illustration-index><text:illustration-index-source text:caption-sequence-name="${xml(category)}"><text:illustration-index-entry-template>${template}</text:illustration-index-entry-template></text:illustration-index-source><text:index-body><text:p>Stale cache</text:p></text:index-body></text:illustration-index>`).join("")}
    <text:table-index><text:table-index-source text:caption-sequence-name="Table" text:use-caption="false"/><text:index-body><text:p>Object names</text:p></text:index-body></text:table-index>
    </office:text></office:body></office:document-content>`)});
  const nodes = [...elements(parseXml(decode((await convert(input)).get("word/document.xml"))))];
  assert.deepEqual(nodes.filter(node => node.localName === "instrText").map(node => node.text.trim()), cases.map(({suffix}) => `TOC \\c "${quoted}"${suffix}`));
  const paragraphs = nodes.filter(node => node.localName === "p");
  assert.deepEqual(paragraphs.map(text), [...cases.map(() => "Stale cache"), "Object names"]);
  assert.ok(![...elements(paragraphs.at(-1)!)].some(node => node.localName === "fldChar"));
});
