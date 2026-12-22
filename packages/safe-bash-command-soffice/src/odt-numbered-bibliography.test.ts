import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";
import reference from "./fixtures/odt-numbered-bibliography/reference.json" with {type: "json"};

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
  } finally {await fs.destroy();}
}

for (const {name, sha256, pages} of reference.cases) it(`matches recorded bibliography PDF labels (${name})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-numbered-bibliography/${name}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sha256);
  const pdf = await convert(input);
  assert.equal(pdf.getPages().length, pages.length);
  for (const [page, text] of pages.entries()) {
    const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), text.replaceAll("\n", ""));
  }
});

function fixture(body: string, prefix = "[", suffix = "]") {
  return createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:styles><text:bibliography-configuration text:prefix="${prefix}" text:suffix="${suffix}" text:numbered-entries="true" text:sort-by-position="true"/></office:styles><office:automatic-styles><style:style style:name="bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`)});
}

it("numbers entries across paragraphs, reuses repeats despite cache and attribute order, and keeps inline formatting", async () => {
  const pdf = await convert(fixture('<text:p>Before <text:span text:style-name="bold"><text:bibliography-mark text:identifier="Z" text:title="First">OLD</text:bibliography-mark></text:span> after</text:p><text:p><text:bibliography-mark text:identifier="A" text:title="Second"/> / <text:bibliography-mark text:title="First" text:identifier="Z">Different cache</text:bibliography-mark></text:p>', "(", ")"));
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Before (1) after(2) / (1)");
  assert.deepEqual(glyphs.slice(7, 10).map(glyph => glyph.fontName), ["Helvetica-Bold", "Helvetica-Bold", "Helvetica-Bold"]);
  assert.equal(glyphs[11]!.fontName, "Helvetica");
});

it("compares entry fields with decoded attributes in bounded storage and restarts numbering per document", async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {assert.ok(size <= 16384); return read.call(this, position, size);});
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {assert.ok(bytes.length <= 16384); return write.call(this, position, bytes);});
  const title = "é🚀".repeat(4096);
  const mark = `<text:bibliography-mark text:identifier="A&amp;B" text:title="${title}"/>`;
  const repeat = `<text:bibliography-mark text:title="${title}" text:identifier="A&#38;B">OLD</text:bibliography-mark>`;
  const different = '<text:bibliography-mark text:identifier="A&amp;B" text:title="Different"/>';
  const pdf = await convert(fixture(`<text:p>${mark}/${different}/${repeat}</text:p>`, "", ""));
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), "1/2/1");
  const second = await convert(fixture(`<text:p>${different}</text:p>`));
  assert.equal(second.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), "[1]");
});
