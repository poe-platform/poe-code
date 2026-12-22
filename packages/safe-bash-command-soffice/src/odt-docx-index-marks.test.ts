import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-docx-index-marks/reference.json" with {type: "json"};

function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
const fixture = (base: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-index-marks/${base}.odt`, import.meta.url)));

async function convert(input: Uint8Array, file = false) {
  const fs = createMemoryFuseFileSystem(), original = input.slice();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "docx", "--outdir", "/", "/input.odt"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = file ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    return parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml")));
  } finally {await fs.destroy();}
}

function inspect(document: XmlElement) {
  const paragraphs: string[] = [], fields: string[] = [], boundaries: {kind: string | undefined; paragraph: number; offset: number}[] = [];
  for (const paragraph of [...elements(document)].filter(node => node.localName === "p")) {
    let text = "";
    for (const node of elements(paragraph)) {
      if (node.localName === "t") text += node.text;
      if (node.localName === "tab") text += "\t";
      if (node.localName === "br") text += "\n";
      if (node.localName === "instrText") fields.push(node.text);
      if (node.localName === "fldChar") boundaries.push({kind: attr(node, "w:fldCharType"), paragraph: paragraphs.length, offset: text.length});
    }
    paragraphs.push(text);
  }
  return {paragraphs, fields, boundaries};
}

for (const {base, ...expected} of reference.cases) it(`preserves recorded index fields and character anchors for ${base}`, async () => {
  const document = await convert(fixture(base));
  assert.deepEqual(inspect(document), expected);
  for (const run of [...elements(document)].filter(node => node.localName === "r" && node.children.some(child => child.localName === "t"))) {
    const nodes = [...elements(run)];
    assert.equal(attr(nodes.find(node => node.localName === "rFonts")!, "w:ascii"), "Arial");
    assert.equal(attr(nodes.find(node => node.localName === "sz")!, "w:val"), "24");
  }
});

it("preserves the range cache through the file CLI", async () => {
  const {base, ...expected} = reference.cases.at(-1)!;
  assert.deepEqual(inspect(await convert(fixture(base), true)), expected);
});

it("retains styled range text, explicit whitespace, and adjacent point markers", async () => {
  const source = createStoredZipArchive({"content.xml": new TextEncoder().encode(`
    <office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0">
      <office:automatic-styles><style:style style:name="bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style></office:automatic-styles>
      <office:body><office:text><text:p>Before <text:alphabetical-index-mark-start text:id="a" text:key1="Fruit"/><text:span text:style-name="bold">A&amp;B</text:span><text:s text:c="2"/>C<text:tab/>D<text:line-break/>E<text:alphabetical-index-mark-end text:id="a"/><text:alphabetical-index-mark text:string-value="Other"/> after</text:p></office:text></office:body>
    </office:document-content>`)});
  const document = await convert(source), actual = inspect(document);
  assert.deepEqual(actual.paragraphs, ["Before A&B  C\tD\nE after"]);
  assert.deepEqual(actual.fields, [' XE "Fruit:A&B  C\tD\nE" ', ' XE "Other" ']);
  assert.deepEqual(actual.boundaries.map(({kind, offset}) => [kind, offset]), [["begin", 7], ["separate", 7], ["end", 17], ["begin", 17], ["separate", 17], ["end", 17]]);
  const bold = [...elements(document)].find(node => node.localName === "r" && node.children.some(child => child.localName === "t" && child.text === "A&B"))!;
  assert.ok([...elements(bold)].some(node => node.localName === "b"));
});

it("streams long Unicode entries and escapes field operands without displaying them", async t => {
  const entry = "é".repeat(2047) + '🍑&quot;\\&amp;' + "杏".repeat(8192);
  const read = PagedStorage.prototype.read;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    assert.ok(size <= 16384, `unbounded read: ${size}`);
    return read.call(this, position, size);
  });
  const source = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>A<text:alphabetical-index-mark text:string-value="${entry}"/>B</text:p></office:text></office:body></office:document-content>`)});
  const actual = inspect(await convert(source));
  assert.deepEqual(actual.paragraphs, ["AB"]);
  assert.deepEqual(actual.fields, [' XE "' + "é".repeat(2047) + '🍑\\"\\\\&' + "杏".repeat(8192) + '" ']);
  assert.deepEqual(actual.boundaries.map(({offset}) => offset), [1, 1, 1]);
});

for (const mode of ["storage failure", "cancel"] as const) it(`preserves input and destination on index-field ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("odt-index-marks-range"), saved = new TextEncoder().encode("previous DOCX");
  const write = PagedStorage.prototype.write;
  let reached = false, diagnostic = "";
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (new TextDecoder().decode(bytes).includes(" XE")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", saved);
    const pending = createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
  } finally {await fs.destroy();}
});
