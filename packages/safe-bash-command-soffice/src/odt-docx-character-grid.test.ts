import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/word-character-grid/docx-reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function nodes(bytes: Uint8Array, part = "word/document.xml") {
  return [...elements(parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get(part))))];
}
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/word-character-grid/${name}.odt`, import.meta.url)));
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem(), original = input.slice();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal,
      command: "soffice", env: {}, ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
    return await readFuseFile(fs, "/input.docx");
  } finally {await fs.destroy();}
}

// Recorded DOCX exports, including 18431 rather than the pre-roundtrip 18432.
for (const sample of reference.cases) it(`exports the recorded ODT character grid to DOCX: ${sample.name}`, async () => {
  const input = await fixture(sample.name);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const document = nodes(await convert(input)), section = document.find(node => node.localName === "sectPr")!;
  const grid = section.children.find(node => node.localName === "docGrid");
  if (sample.grid.type === "default") assert.equal(grid, undefined);
  else {
    assert.ok(grid);
    assert.equal(attr(grid, "type"), sample.grid.type);
    assert.equal(attr(grid, "linePitch"), sample.grid.linePitch);
    assert.equal(attr(grid, "charSpace"), sample.grid.type === "lines" ? undefined : sample.grid.charSpace);
  }
  const inputParagraphs = nodes(input, "content.xml").filter(node => node.localName === "p");
  const paragraphs = document.filter(node => node.localName === "p");
  assert.equal(paragraphs.length, inputParagraphs.length);
  assert.equal(document.filter(node => node.localName === "t").map(node => node.text).join(""), inputParagraphs.flatMap(node => [...elements(node)]).map(node => node.text).join(""));
  for (const paragraph of paragraphs) {
    const snap = paragraph.children.find(node => node.localName === "pPr")?.children.find(node => node.localName === "snapToGrid");
    assert.equal(snap && attr(snap, "val") === "false", sample.name === "snap8-off");
  }
  assert.equal(document.some(node => node.localName === "spacing" && attr(node, "val") !== undefined), false);
});

it("uses the selected master and inherited grid defaults in every section, independently of run font size", async () => {
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  const input = createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:default-page-layout><style:page-layout-properties style:layout-grid-mode="both" style:layout-grid-standard-mode="true" style:layout-grid-base-width="16.5pt" style:layout-grid-snap-to="false"/></style:default-page-layout><style:style style:name="Parent" style:family="paragraph" style:master-page-name="Chosen"/></office:styles><office:automatic-styles><style:page-layout style:name="unused"><style:page-layout-properties style:layout-grid-mode="none"/></style:page-layout><style:page-layout style:name="active"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" style:layout-grid-base-height="24pt" style:layout-grid-lines="26"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Unused" style:page-layout-name="unused"/><style:master-page style:name="Chosen" style:page-layout-name="active"/></office:master-styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Body" style:family="paragraph" style:parent-style-name="Parent"><style:text-properties fo:font-size="20pt"/></style:style><style:style style:name="Columns" style:family="section"><style:section-properties><style:columns fo:column-count="2" fo:column-gap="12pt"/></style:section-properties></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Body">First</text:p><text:section text:name="Columns" text:style-name="Columns"><text:p>Second</text:p></text:section><text:p>Third</text:p></office:text></office:body></office:document-content>`)
  });
  const document = nodes(await convert(input)), sections = document.filter(node => node.localName === "sectPr");
  assert.equal(sections.length, 3);
  for (const section of sections) {
    const grid = section.children.find(node => node.localName === "docGrid")!;
    assert.ok(grid);
    assert.deepEqual([attr(grid, "type"), attr(grid, "linePitch"), attr(grid, "charSpace")], ["linesAndChars", "480", "18431"]);
    assert.ok(section.children.indexOf(grid) > section.children.findIndex(node => node.localName === "cols"));
  }
  assert.ok(document.some(node => node.localName === "sz" && attr(node, "val") === "40"));
});

for (const failure of ["cancellation", "storage", "output limit"] as const)
  it(`cleans up character grids and preserves existing DOCX on ${failure}`, async t => {
    const input = await fixture("snap8"), previous = encode("existing DOCX"), backing = createMemoryFuseFileSystem(), controller = new AbortController();
    const scratch = new Set<unknown>(), write = PagedStorage.prototype.write;
    let gridWritten = false;
    t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
      assert.ok(bytes.length <= 16384);
      if (new TextDecoder().decode(bytes).includes('<w:docGrid w:type="snapToChars"')) {
        gridWritten = true;
        if (failure === "cancellation") controller.abort();
        if (failure === "storage") throw new Error("grid storage failed");
      }
      return write.call(this, position, bytes);
    });
    const fs = {...backing,
      async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
      async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);}
    };
    try {
      await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", previous);
      const operation = runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem: fs, signal: controller.signal,
        limits: failure === "output limit" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}});
      if (failure === "storage") assert.equal((await operation).exitCode, 1);
      else await assert.rejects(operation, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
      assert.ok(gridWritten);
      assert.equal(scratch.size, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    } finally {await fs.destroy();}
  });
