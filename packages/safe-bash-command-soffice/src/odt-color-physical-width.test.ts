import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";
import reference from "./fixtures/odt-color-physical-width.json" with {type: "json"};

const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" office:version="1.2"';
function fixture(size: number, spaces: boolean, kerning: boolean, color: string, mode = "ordinary", family = "Arial") {
  const gap = spaces ? " " : "";
  const middle = mode === "siblings" ? [..."Plain"].map(value => `<text:span text:style-name="Probe">${value}</text:span>`).join("")
    : '<text:span text:style-name="Probe">Plain</text:span>';
  const content = mode === "nested-reset"
    ? `<text:span text:style-name="Probe"><text:span text:style-name="Reset">First${gap}</text:span>Plain<text:span text:style-name="Reset">${gap}Last</text:span></text:span>`
    : `First${gap}${middle}${gap}Last`;
  const encode = (value: string) => new TextEncoder().encode(value);
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.text"),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Probe" style:family="text"><style:text-properties fo:color="#${color}"/></style:style><style:style style:name="Reset" style:family="text"><style:text-properties fo:color="#000000"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Base">${content}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:style style:name="Base" style:family="paragraph"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt" fo:margin-left="0pt" fo:margin-right="0pt" fo:text-indent="0pt" fo:line-height="normal" fo:text-align="left" fo:border="none" fo:padding="0pt"/><style:text-properties fo:font-family="${family}" fo:font-size="${size}pt" fo:font-weight="normal" fo:font-style="normal" style:font-kerning="${kerning}"/></style:style><style:default-style style:family="paragraph"><style:paragraph-properties style:tab-stop-distance="48pt"/></style:default-style></office:styles><office:automatic-styles><style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin-left="54pt" fo:margin-right="54pt" fo:margin-top="54pt" fo:margin-bottom="54pt" fo:border="none" fo:padding="0pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm1"/></office:master-styles></office:document-styles>`)
  });
}

async function render(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 / LibreOfficeDev 24.8.8.0.0
// Emscripten: 16 color-only inputs (size × spaces × kerning × black/blue).
// The four geometry records share origins and outlines across color/kerning.
// Origins are the independent text trace; outlines are from the reference PDF.
for (const sample of reference) for (const kerning of [false, true]) for (const color of ["000000", "0000ff"])
it(`completes physical color width at ${sample.size}pt, spaces=${sample.spaces}, kerning=${kerning}, color=${color}`, async () => {
  const pdf = await render(fixture(sample.size, sample.spaces, kerning, color)), page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual([page.width, page.height], sample.page);
  assert.equal(display.paths.length, 0);
  assert.equal(display.images.length, 0);
  assert.equal(display.glyphs.map(g => g.unicode).join(""), sample.text);
  const middle = sample.spaces ? 6 : 5;
  for (const [index, glyph] of display.glyphs.entries()) {
    assert.equal(glyph.fontName, sample.font);
    assert.equal(glyph.fontSize, sample.size);
    assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]!) < 0.0001, `glyph ${index} x: ${glyph.matrix[4]}, expected ${sample.x[index]}`);
    assert.ok(Math.abs(page.height - glyph.baselineY - sample.y) < 0.0001);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: color === "0000ff" && index >= middle && index < middle + 5 ? 1 : 0});
  }
  const outlines = display.glyphs.map(g => g.outline?.segments.map(s => Object.fromEntries(Object.entries(s).map(([key, value]) =>
    [key, typeof value === "number" ? Number(((value - (key.startsWith("x") ? g.matrix[4] : g.baselineY)) / g.fontSize).toFixed(12)) : value]))));
  assert.equal(createHash("sha256").update(JSON.stringify(outlines)).digest("hex"), sample.outlineSha256);
});

for (const size of [10.5, 12.25, 12.5, 14.75]) for (const family of ["Arial", "Helvetica", "Liberation Sans"])
it(`keeps ${family} ${size}pt spaced color siblings and nested resets equivalent`, async () => {
  const ordinary = (await render(fixture(size, true, false, "0000ff", "ordinary", family))).getPage(0).evaluateDisplayList();
  for (const mode of ["siblings", "nested-reset"]) {
    const display = (await render(fixture(size, true, false, "0000ff", mode, family))).getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.length, ordinary.glyphs.length);
    for (const [index, glyph] of display.glyphs.entries()) {
      const wanted = ordinary.glyphs[index]!;
      assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize, glyph.color],
        [wanted.unicode, wanted.fontName, wanted.fontSize, wanted.color]);
      glyph.matrix.forEach((value, i) => assert.ok(Math.abs(value - wanted.matrix[i]!) < 1e-9, `${mode} glyph ${index}`));
      assert.ok(Math.abs(glyph.advanceWidth - wanted.advanceWidth) < 1e-9);
      assert.equal(glyph.baselineY, wanted.baselineY);
    }
    assert.deepEqual(display.paths, ordinary.paths);
    assert.deepEqual(display.images, ordinary.images);
  }
});

for (const failure of ["input limit", "output limit", "cancellation"] as const)
it(`keeps fractional color completion atomic on ${failure}`, async () => {
  const input = fixture(12.5, true, false, "0000ff"), previous = new TextEncoder().encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel fractional color portions");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(async () => createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 100} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}
    }), failure === "cancellation" ? error => error === reason : {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
