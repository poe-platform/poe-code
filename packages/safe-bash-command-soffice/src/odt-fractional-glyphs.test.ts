import assert from "node:assert/strict";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";
import reference from "./fixtures/odt-fractional-glyphs/wasm.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
function fixture(sample: {family: string; face: string; size: number}, body = "BeforeTestAfter", width = 504) {
  return createStoredZipArchive({
    "mimetype": encode(`application/vnd.oasis.opendocument.text`),
    "META-INF/manifest.xml": encode(`<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/></manifest:manifest>`),
    "content.xml": encode(`<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:style style:name="P1" style:family="paragraph" style:parent-style-name="Base" style:master-page-name="Standard"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt"/><style:text-properties/></style:style><style:style style:name="T1" style:family="text"><style:text-properties/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="P1">${body}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<?xml version="1.0" encoding="UTF-8"?><office:document-styles xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:styles><style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-family="${sample.family}" fo:font-size="${sample.size}pt" fo:font-weight="${sample.face.includes("bold") ? "bold" : "normal"}" fo:font-style="${sample.face.includes("italic") ? "italic" : "normal"}" fo:color="#3466A3"/></style:style></office:styles><office:automatic-styles><style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin-left="0.75in" fo:margin-top="0.75in" fo:margin-right="${558 - width}pt" fo:margin-bottom="0.75in"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm1"/></office:master-styles></office:document-styles>`)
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

// Recorded @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0
// Emscripten. These 60 plain inputs have no spans or decorations. Only authored
// 18.25pt differs from its PDF paint size. Coordinates are rounded to 6 decimals.
for (const sample of reference)
it(`positions ordinary ODT ${sample.family} ${sample.face} ${sample.size}pt glyphs`, async () => {
  const glyphs = await convert(fixture(sample));
  assert.equal(glyphs.map(g => g.unicode).join(""), "BeforeTestAfter");
  for (const [index, glyph] of glyphs.entries()) {
    assert.equal(glyph.fontSize, Math.round(sample.size * 10) / 10);
    // The recording reader truncates long PostScript names.
    assert.equal(glyph.fontName.slice(0, sample.font.length), sample.font);
    assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]!) < 0.0001, `glyph ${index}: ${glyph.matrix[4]}, expected ${sample.x[index]}`);
    assert.ok(Math.abs(792 - glyph.baselineY - sample.y) < 0.0001);
  }
});

// Source-derived controls, not additional WASM recordings: Liberation Mono has
// hmtx 1229/2048em and PDF width 600. drawHorizontalGlyphs subtracts adjacent
// 8640dpi positions in the 720dpi device, then truncates (600 - advance + 0.5).
for (const [size, adjustments] of [
  [8.25, [4, 4, 4, 4, 4, 3, 4, 4, 4, 4]],
  [8.35, [4, 3, 4, 4, 4, 3, 4, 4, 3, 4]],
  [12.25, [2, 2, 2, 2, 2, 2, 2, 2, 2, 2]],
  [18.25, [2, 2, 1, 2, 2, 2, 2, 1, 2, 2]]
] as const) {
  const sample = {family: "Courier New", face: "regular", size};
  for (const [label, body] of [["plain", "AAAAAAAAAAA"], ["space", "AAAAA AAAAA"], ["span", '<text:span text:style-name="T1">AAAAA AAAAA</text:span>'], ["split span", 'AAAAA <text:span text:style-name="T1">AAAAA</text:span>']] as const)
  it(`keeps fractional ${size}pt physical advances through ${label}`, async () => {
    const glyphs = await convert(fixture(sample, body)), paint = Math.round(size * 10) / 10;
    assert.equal(glyphs.length, 11);
    for (const [index, adjustment] of adjustments.entries()) {
      const advance = glyphs[index + 1]!.matrix[4] - glyphs[index]!.matrix[4];
      assert.ok(Math.abs(advance - (600 - adjustment) * paint / 1000) < 0.00001, `advance ${index}: ${advance}`);
    }

  });
  it(`fits ${size}pt words using authored widths instead of the rounded paint height`, async () => {
    const width = 11 * size * 0.6 + 0.1;
    const exact = await convert(fixture(sample, "AAAAA AAAAA", width));
    const rounded = await convert(fixture({...sample, size: Math.round(size * 10) / 10}, "AAAAA AAAAA", width));
    assert.equal(new Set(exact.map(g => g.baselineY)).size, 1);
    assert.equal(new Set(rounded.map(g => g.baselineY)).size, 2);
  });
}

for (const failure of ["output limit", "cancellation", "storage"] as const)
it(`preserves fractional ODT input and prior output on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = fixture({family: "Courier New", face: "regular", size: 8.25}), previous = encode("previous PDF");
  const write = PagedStorage.prototype.write;
  let reachedPaint = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (new TextDecoder().decode(bytes).includes("8.3 Tf")) {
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

it("keeps fractional glyph storage bounded across wrapped lines", async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let largestRead = 0, largestWrite = 0;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length); return write.call(this, position, bytes);
  });
  const glyphs = await convert(fixture({family: "Arial", face: "regular", size: 18.25}, "AAAAA ".repeat(50).trim()));
  assert.equal(glyphs.filter(g => g.unicode === "A").length, 250);
  assert.ok(new Set(glyphs.map(g => g.baselineY)).size > 3);
  assert.ok(largestRead <= 16384, `read ${largestRead}`);
  assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
});
