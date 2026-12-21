import assert from "node:assert/strict";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";
import reference from "./fixtures/odt-table-fractional-glyphs/wasm.json" with {type: "json"};
import bodyReference from "./fixtures/odt-fractional-glyphs/wasm.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
function fixture(sample: {family: string; size: number; mode: string; face?: string}, body = "AV jolt Test", width = 144) {
  return createStoredZipArchive({
    "mimetype": encode("application/vnd.oasis.opendocument.text"),
    "content.xml": encode(`<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" office:version="1.2"><office:automatic-styles><style:style style:name="P1" style:family="paragraph"><style:paragraph-properties/><style:text-properties fo:font-family="${sample.family}" fo:font-size="${sample.size}pt" fo:color="#000000" fo:font-weight="${sample.face?.includes("bold") ? "bold" : "normal"}" fo:font-style="${sample.face?.includes("italic") ? "italic" : "normal"}"/></style:style><style:style style:name="Table" style:family="table"><style:table-properties xmlns:ns0="urn:oasis:names:tc:opendocument:xmlns:table:1.0" style:width="${width}pt" ns0:align="left"/></style:style><style:style style:name="C1" style:family="table-column"><style:table-column-properties style:column-width="${width}pt"/></style:style><style:style style:name="C2" style:family="table-column"><style:table-column-properties style:column-width="${width}pt"/></style:style><style:style style:name="Row" style:family="table-row"><style:table-row-properties style:min-row-height="0.4in"/></style:style><style:style style:name="Cell" style:family="table-cell"><style:table-cell-properties fo:padding="0pt" fo:border="none"/></style:style><style:style style:name="Same" style:family="text"><style:text-properties/></style:style><style:style style:name="Mixed" style:family="text"><style:text-properties fo:font-size="18.25pt" fo:font-weight="bold" fo:font-style="italic"/></style:style><style:style style:name="Exact" style:family="text"><style:text-properties fo:font-size="12.3pt"/></style:style></office:automatic-styles><office:body><office:text>${sample.mode === "table" ? `<ns1:table xmlns:ns1="urn:oasis:names:tc:opendocument:xmlns:table:1.0" ns1:name="T" ns1:style-name="Table"><ns1:table-column ns1:style-name="C1"/><ns1:table-row ns1:style-name="Row"><ns1:table-cell ns1:style-name="Cell" office:value-type="string"><text:p text:style-name="P1">${body}</text:p></ns1:table-cell></ns1:table-row></ns1:table>` : `<text:p text:style-name="P1">${body}</text:p>`}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<?xml version="1.0" encoding="UTF-8"?><office:document-styles xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" office:version="1.2"><office:styles/><office:automatic-styles><style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin-left="0.75in" fo:margin-top="0.75in" fo:margin-right="${558 - width}pt" fo:margin-bottom="0.75in"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm1"/></office:master-styles></office:document-styles>`),
    "META-INF/manifest.xml": encode(`<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/></manifest:manifest>`),
  });
}

async function convert(input: Uint8Array) {
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 (wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0),
// LibreOfficeDev 24.8.8.0.0 Emscripten: three families, four authored sizes,
// identical left-aligned table/body text. No native or live WASM oracle in tests.
for (const sample of reference)
it(`paints recorded ODT ${sample.mode} ${sample.family} ${sample.size}pt glyphs`, async () => {
  const glyphs = await convert(fixture(sample));
  assert.equal(glyphs.map(g => g.unicode).join(""), "AV jolt Test");
  assert.equal(glyphs.length, sample.x.length);
  for (const [index, glyph] of glyphs.entries()) {
    assert.equal(glyph.fontSize, sample.height);
    assert.equal(glyph.fontName, sample.font);
    assert.ok(Math.abs(792 - glyph.baselineY - sample.y) < 0.0001, `baseline ${index}`);
    assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]!) < 0.0001, `glyph ${index}: ${glyph.matrix[4]} != ${sample.x[index]}`);
  }
});

// Reuse the already recorded body controls at the identical table origin.
for (const sample of bodyReference.filter(s => ["regular", "bolditalic"].includes(s.face) && [12, 18.25, 18.3].includes(s.size)))
it(`preserves recorded ${sample.family} ${sample.face} ${sample.size}pt in a plain table run`, async () => {
  const glyphs = await convert(fixture({...sample, mode: "table"}, "BeforeTestAfter", 300));
  assert.equal(glyphs.map(g => g.unicode).join(""), "BeforeTestAfter");
  for (const [index, glyph] of glyphs.entries()) {
    assert.equal(glyph.fontSize, Math.round(sample.size * 10) / 10);
    assert.equal(glyph.fontName?.slice(0, sample.font.length), sample.font);
    assert.ok(Math.abs(792 - glyph.baselineY - sample.y) < 0.0001);
    assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]!) < 0.0001, `glyph ${index}: ${glyph.matrix[4]} != ${sample.x[index]}`);
  }
});

for (const family of ["Arial", "Times New Roman", "Courier New"])
for (const size of [12.25, 18.25]) {
  const sample = {family, size, mode: "table"};
  it(`preserves equivalent ${family} ${size}pt span boundaries`, async () => {
    const plain = await convert(fixture(sample));
    const split = await convert(fixture(sample, 'AV <text:span text:style-name="Same">jolt</text:span> Test'));
    assert.equal(split.length, plain.length);
    for (const [index, glyph] of split.entries()) {
      const control = plain[index]!;
      assert.equal(glyph.unicode, control.unicode);
      assert.equal(glyph.fontSize, control.fontSize);
      assert.equal(glyph.fontName, control.fontName);
      assert.equal(glyph.baselineY, control.baselineY);
      assert.ok(Math.abs(glyph.matrix[4] - control.matrix[4]) < 0.00001);
    }
  });
  it(`keeps ${family} ${size}pt mixed table runs on the body layout grid`, async () => {
    const body = 'AV<text:span text:style-name="Mixed">jolt</text:span><text:span text:style-name="Exact">Test</text:span>AV';
    const table = await convert(fixture(sample, body, 300));
    const control = await convert(fixture({...sample, mode: "body"}, body, 300));
    assert.equal(table.map(g => g.unicode).join(""), "AVjoltTestAV");
    assert.equal(table.length, control.length);
    for (const [index, glyph] of table.entries()) {
      assert.equal(glyph.fontSize, control[index]!.fontSize);
      assert.equal(glyph.fontName, control[index]!.fontName);
      assert.ok(Math.abs(glyph.matrix[4] - control[index]!.matrix[4]) < 0.00001, `glyph ${index}: ${glyph.matrix[4]} != ${control[index]!.matrix[4]}`);
    }
  });
}

for (const size of [12.25, 18.25])
it(`fits table words at authored ${size}pt before device rounding`, async () => {
  const width = 11 * size * 0.6 + 0.1, sample = {family: "Courier New", size, mode: "table"};
  const exact = await convert(fixture(sample, "AAAAA AAAAA", width));
  const rounded = await convert(fixture({...sample, size: Math.round(size * 10) / 10}, "AAAAA AAAAA", width));
  assert.equal(new Set(exact.map(g => g.baselineY)).size, 1);
  assert.equal(new Set(rounded.map(g => g.baselineY)).size, 2);
  const wrapped = await convert(fixture(sample, 'AAAAA <text:span text:style-name="Same">AAAAA AAAAA</text:span>', width));
  assert.equal(new Set(wrapped.map(g => g.baselineY)).size, 2);
  const second = wrapped.filter(g => g.baselineY !== wrapped[0]!.baselineY);
  for (const [index, glyph] of second.entries()) assert.ok(Math.abs(glyph.matrix[4] - exact[index]!.matrix[4]) < 0.00001);
});

for (const failure of ["output limit", "cancellation", "storage"] as const)
it(`preserves fractional table input and prior output on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = fixture({family: "Courier New", size: 12.25, mode: "table"}), previous = encode("previous PDF");
  const write = PagedStorage.prototype.write;
  let reachedPaint = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (new TextDecoder().decode(bytes).includes("12.3 Tf")) {
      reachedPaint = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("glyph storage failed");
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const operation = async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1000} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "storage") assert.equal((await operation()).exitCode, 1);
    else await assert.rejects(operation, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
    assert.ok(reachedPaint);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});

it("keeps fractional table glyph storage bounded across wrapped lines", async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let largestRead = 0, largestWrite = 0;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length); return write.call(this, position, bytes);
  });
  const glyphs = await convert(fixture({family: "Arial", size: 18.25, mode: "table"}, "AAAAA ".repeat(50).trim(), 504));
  assert.equal(glyphs.filter(g => g.unicode === "A").length, 250);
  assert.ok(new Set(glyphs.map(g => g.baselineY)).size > 3);
  assert.ok(largestRead <= 16384, `read ${largestRead}`);
  assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
});
