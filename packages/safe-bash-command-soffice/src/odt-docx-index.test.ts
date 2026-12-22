import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import reference from "./fixtures/odt-docx-index/reference.json" with {type: "json"};

function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
const text = (node: XmlElement) => [...elements(node)].filter(child => child.localName === "t").map(child => child.text).join("");
const fixture = (base: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-index/${base}.odt`, import.meta.url)));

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

// Compact expectations recorded from real WASM exports; cached labels are not refreshed.
for (const expected of reference.cases) it(`preserves editable INDEX semantics for ${expected.base}`, async () => {
  const input = fixture(expected.base);
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSHA256);
  const parts = await convert(input), document = parseXml(new TextDecoder().decode(parts.get("word/document.xml")));
  const nodes = [...elements(document)], paragraphs = nodes.filter(node => node.localName === "p");
  assert.deepEqual(paragraphs.map(text), expected.paragraphs);
  assert.deepEqual(nodes.filter(node => node.localName === "instrText").map(node => node.text.trim()), expected.fields.map(field => field.trim()));
  assert.deepEqual(nodes.filter(node => node.localName === "fldChar").map(node => attr(node, "w:fldCharType")), expected.fields.length ? ["begin", "separate", "end"] : []);
  if (!expected.fields.length) return;
  const first = paragraphs[2]!, last = paragraphs.at(-3)!;
  assert.ok([...elements(first)].some(node => attr(node, "w:fldCharType") === "begin"));
  assert.ok([...elements(last)].some(node => attr(node, "w:fldCharType") === "end"));
  for (const paragraph of [paragraphs[0]!, paragraphs[1]!, ...paragraphs.slice(-2)]) {
    assert.ok(![...elements(paragraph)].some(node => node.localName === "fldChar"), "heading and surrounding text stay outside the field");
  }
  assert.ok(!nodes.some(node => attr(node, "w:dirty")), "conversion does not request cache recomputation");
});

it("adds only field metadata to the existing cached paragraphs and ZIP parts", async () => {
  const plain = await convert(fixture("generated-index-plain-cache")), index = await convert(fixture("generated-index-basic"));
  assert.deepEqual([...index.keys()], [...plain.keys()]);
  for (const [name, bytes] of index) {
    if (name === "word/document.xml") {
      assert.deepEqual(retained(parseXml(new TextDecoder().decode(bytes))), retained(parseXml(new TextDecoder().decode(plain.get(name)))));
    } else assert.deepEqual(bytes, plain.get(name), name);
  }
});

it("keeps separate indexes, styled cached runs, nested fields, and empty controls", async () => {
  const paragraph = '<text:p text:style-name="Entry">Cached <text:span text:style-name="Emphasis">Banana</text:span>, <text:span text:style-name="Emphasis">9</text:span></text:p>';
  const input = (wrapped: boolean) => createStoredZipArchive({"content.xml": new TextEncoder().encode(`
    <office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0">
      <office:automatic-styles>
        <style:style style:name="Entry" style:family="paragraph"><style:paragraph-properties fo:margin-left="0.3in" fo:margin-bottom="6pt"/></style:style>
        <style:style style:name="Emphasis" style:family="text"><style:text-properties fo:font-weight="bold" fo:color="#225588"/></style:style>
      </office:automatic-styles><office:body><office:text>
      ${wrapped ? `<text:alphabetical-index><text:alphabetical-index-source>
        <text:alphabetical-index-entry-template text:outline-level="3"><text:index-entry-text/><text:index-entry-span>&quot;&amp; </text:index-entry-span><text:index-entry-page-number/></text:alphabetical-index-entry-template>
      </text:alphabetical-index-source><text:index-body><text:index-title>` : ""}
      <text:p>Index title</text:p>${wrapped ? "</text:index-title>" : ""}${paragraph}
      ${wrapped ? "</text:index-body></text:alphabetical-index>" : ""}
      <text:p>Between</text:p>
      <text:alphabetical-index><text:alphabetical-index-source text:comma-separated="1" text:alphabetical-separators="1"/>
        <text:index-body><text:p>Cached <text:title>Book title</text:title></text:p></text:index-body>
      </text:alphabetical-index>
      <text:alphabetical-index/>
      <text:alphabetical-index><text:alphabetical-index-source/><text:index-body/></text:alphabetical-index>
      <text:p>After</text:p>
      </office:text></office:body>
    </office:document-content>`),
    "meta.xml": new TextEncoder().encode('<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><office:meta><dc:title>Book title</dc:title></office:meta></office:document-meta>')});
  const document = parseXml(new TextDecoder().decode((await convert(input(true))).get("word/document.xml"))), nodes = [...elements(document)];
  assert.deepEqual(nodes.filter(node => node.localName === "instrText").map(node => node.text.trim()), ['INDEX \\e "\\"& "', 'INDEX \\r \\h "A"', "TITLE"]);
  assert.deepEqual(nodes.filter(node => node.localName === "fldChar").map(node => attr(node, "w:fldCharType")), ["begin", "separate", "end", "begin", "separate", "begin", "separate", "end", "end"]);
  const paragraphs = nodes.filter(node => node.localName === "p");
  assert.deepEqual(paragraphs.map(text), ["Index title", "Cached Banana, 9", "Between", "Cached Book title", "After"]);
  const plain = parseXml(new TextDecoder().decode((await convert(input(false))).get("word/document.xml")));
  assert.deepEqual(retained(paragraphs[1]!), retained([...elements(plain)].filter(node => node.localName === "p")[1]!));
});
