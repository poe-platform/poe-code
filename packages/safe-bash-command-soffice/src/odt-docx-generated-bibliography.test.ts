import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import reference from "./fixtures/odt-docx-generated-bibliography/reference.json" with {type: "json"};

function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
const text = (node: XmlElement) => [...elements(node)].filter(child => child.localName === "t").map(child => child.text).join("");
const fixture = (base: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-generated-bibliography/${base}.odt`, import.meta.url)));

function retained(node: XmlElement): unknown {
  return {name: node.name, attributes: node.attributes, text: node.text,
    children: node.children.filter(child => !(child.localName === "r" && child.children.some(part => part.localName === "fldChar" || part.localName === "instrText"))).map(retained)};
}

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return readZipArchiveEntries(await readFuseFile(fs, "/input.docx"));
  } finally {await fs.destroy();}
}

// Recorded from corrected, uniquely named styles in the actual WASM exports.
for (const expected of reference.cases) it(`preserves editable bibliography semantics for ${expected.base}`, async () => {
  const input = fixture(expected.base);
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
  const parts = await convert(input), document = parseXml(new TextDecoder().decode(parts.get("word/document.xml")));
  const nodes = [...elements(document)], paragraphs = nodes.filter(node => node.localName === "p");
  assert.deepEqual(paragraphs.map(text), expected.paragraphs);
  assert.deepEqual(nodes.filter(node => node.localName === "instrText").map(node => node.text), expected.fields);
  assert.deepEqual(paragraphs.map(paragraph => [...elements(paragraph)].filter(node => node.localName === "fldChar").map(node => attr(node, "w:fldCharType"))), expected.fieldParagraphs);
  assert.ok(!nodes.some(node => attr(node, "w:dirty")), "conversion does not request cache recomputation");
  assert.ok(!nodes.some(node => node.localName === "sdt"), "bibliographies do not use the TOC content control");
});

it("adds only field metadata to the existing cached paragraphs and ZIP parts", async () => {
  const plain = await convert(fixture("generated-bibliography-plain-cache")), bibliography = await convert(fixture("generated-bibliography-basic"));
  assert.deepEqual([...bibliography.keys()], [...plain.keys()]);
  for (const [name, bytes] of bibliography) {
    if (name === "word/document.xml") {
      assert.deepEqual(retained(parseXml(new TextDecoder().decode(bytes))), retained(parseXml(new TextDecoder().decode(plain.get(name)))));
    } else assert.deepEqual(bytes, plain.get(name), name);
  }
});

it("keeps separate bibliographies, styled caches, nested fields, and empty controls", async () => {
  const paragraph = '<text:p text:style-name="Entry">Old <text:span text:style-name="Emphasis">Author</text:span>. <text:span text:style-name="Emphasis">1999</text:span></text:p>';
  const input = (wrapped: boolean) => createStoredZipArchive({"content.xml": new TextEncoder().encode(`
    <office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0">
      <office:automatic-styles>
        <style:style style:name="Entry" style:family="paragraph"><style:paragraph-properties fo:margin-left="0.3in" fo:margin-bottom="6pt"/></style:style>
        <style:style style:name="Emphasis" style:family="text"><style:text-properties fo:font-weight="bold" fo:color="#225588"/></style:style>
      </office:automatic-styles><office:body><office:text>
      ${wrapped ? '<text:bibliography><text:bibliography-source/><text:index-body><text:index-title>' : ""}
      <text:p>References</text:p>${wrapped ? "</text:index-title>" : ""}${paragraph}
      ${wrapped ? "</text:index-body></text:bibliography>" : ""}
      <text:p>Between</text:p>
      <text:bibliography><text:bibliography-source><text:bibliography-entry-template text:bibliography-type="book"><text:index-entry-bibliography text:bibliography-data-field="author"/></text:bibliography-entry-template></text:bibliography-source>
        <text:index-body><text:p>Cached <text:title>Book title</text:title></text:p></text:index-body>
      </text:bibliography>
      <text:bibliography/>
      <text:bibliography><text:bibliography-source/><text:index-body/></text:bibliography>
      <text:p>After</text:p>
      </office:text></office:body>
    </office:document-content>`),
    "meta.xml": new TextEncoder().encode('<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><office:meta><dc:title>Book title</dc:title></office:meta></office:document-meta>')});
  const document = parseXml(new TextDecoder().decode((await convert(input(true))).get("word/document.xml"))), nodes = [...elements(document)];
  assert.deepEqual(nodes.filter(node => node.localName === "instrText").map(node => node.text.trim()), ["BIBLIOGRAPHY", "BIBLIOGRAPHY", "TITLE"]);
  assert.deepEqual(nodes.filter(node => node.localName === "fldChar").map(node => attr(node, "w:fldCharType")), ["begin", "separate", "end", "begin", "separate", "begin", "separate", "end", "end"]);
  const paragraphs = nodes.filter(node => node.localName === "p");
  assert.deepEqual(paragraphs.map(text), ["References", "Old Author. 1999", "Between", "Cached Book title", "After"]);
  const plain = parseXml(new TextDecoder().decode((await convert(input(false))).get("word/document.xml")));
  assert.deepEqual(retained(document), retained(plain));
  assert.ok([...elements(paragraphs[1]!)].some(node => node.localName === "b"), "cached author formatting survives");
  assert.ok([...elements(paragraphs[1]!)].some(node => node.localName === "color" && attr(node, "w:val") === "225588"));
});
