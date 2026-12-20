import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";
import reference from "./fixtures/odt-bold-single-underline.json" with {type: "json"};
import italicReference from "./fixtures/odt-bold-italic-single-underline.json" with {type: "json"};

const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" office:version="1.3"';
function fixture(mode: string, split = false, italic = false) {
  const span = (value: string, style: string) => (split ? [...value] : [value]).map(part => `<text:span text:style-name="${style}">${part}</text:span>`).join("");
  const content = mode === "whole" ? span("BeforeInnerAfter", "T1") : mode === "nested-reset"
    ? `<text:span text:style-name="T1">${split ? span("Before", "T1") : "Before"}${span("Inner", "T2")}${split ? span("After", "T1") : "After"}</text:span>`
    : span("Before", "T1") + span("Inner", mode === "same-split" ? "T1" : "T2") + span("After", "T1");
  const encode = (value: string) => new TextEncoder().encode(value);
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.text"),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="P1" style:family="paragraph"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt" fo:text-align="left"/></style:style>${["bold", "normal"].map((weight, index) => `<style:style style:name="T${index + 1}" style:family="text"><style:text-properties fo:font-family="Arial" fo:font-size="12pt" fo:font-weight="${weight}" style:letter-kerning="false" fo:color="#0000ff" style:text-underline-style="solid" style:text-underline-type="single" fo:font-style="${italic ? "italic" : "normal"}"/></style:style>`).join("")}</office:automatic-styles><office:body><office:text><text:p text:style-name="P1">${content}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles/><office:automatic-styles><style:page-layout style:name="PM"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin-top="72pt" fo:margin-bottom="72pt" fo:margin-left="72pt" fo:margin-right="72pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="PM"/></office:master-styles></office:document-styles>`),
    "META-INF/manifest.xml": encode('<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/></manifest:manifest>')
  });
}

// Recorded @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0
// Emscripten; wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Four recorded full pages per posture, including whole/equivalent controls.
// BoldItalic identities use full PDF BaseFont names; texttrace abbreviates them.
// Mixed reference PDFs contain two blank glyphs per underline portion. Only
// authored glyphs are retained; the stroke uses their recorded portion geometry.
// Glyph origins/colors come from the independent PDF text trace; normalized
// outlines come from its embedded font, not from the implementation under test.
for (const italic of [false, true]) for (const sample of italic ? italicReference : reference) for (const split of [false, true])
it(`paints ODT Arial ${sample.mode} bold${italic ? " italic" : ""} single-underline portions${split ? " with fragmented spans" : ""} at recorded origins`, async () => {
  const input = fixture(sample.mode, split, italic), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    });
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf")), page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([page.width, page.height], sample.page);
    assert.equal(display.paths.length, sample.lines.length);
    for (const [index, path] of display.paths.entries()) {
      const wanted = sample.lines[index]!, [start, end] = path.segments;
      assert.equal(path.segments.length, 2);
      assert.ok(start?.kind === "move" && end?.kind === "line");
      for (const [actual, expected] of [[start.x, wanted.start[0]!], [end.x, wanted.end[0]!],
        [page.height - start.y, wanted.start[1]!], [page.height - end.y, wanted.end[1]!], [path.strokeWidth, wanted.width]]) {
        assert.ok(Math.abs(actual! - expected!) < 0.0001, `stroke ${index}: ${actual}, expected ${expected}`);
      }
      const [r, g, b] = wanted.color;
      assert.deepEqual(path.strokeColor, {r, g, b});
    }
    assert.equal(display.images.length, 0);
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "BeforeInnerAfter");
    for (const [index, glyph] of display.glyphs.entries()) {
      assert.equal(glyph.fontName, sample.fonts[index]);
      assert.equal(glyph.fontSize, sample.size);
      assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]!) < 0.0001, `glyph ${index} x: ${glyph.matrix[4]}, expected ${sample.x[index]}`);
      assert.ok(Math.abs(page.height - glyph.baselineY - sample.y) < 0.0001);
      const [r, g, b] = sample.color;
      assert.deepEqual(glyph.color, {r, g, b});
    }
    const outlines = display.glyphs.map(g => g.outline?.segments.map(s => Object.fromEntries(Object.entries(s).map(([key, value]) =>
      [key, typeof value === "number" ? Number(((value - (key.startsWith("x") ? g.matrix[4] : g.baselineY)) / g.fontSize).toFixed(6)) : value]))));
    assert.equal(createHash("sha256").update(JSON.stringify(outlines)).digest("hex"), sample.outlineSha256);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const italic of [false, true]) for (const failure of ["input limit", "output limit", "cancellation"] as const)
it(`keeps bold${italic ? " italic" : ""} single-underline portions atomic on ${failure}`, async () => {
  const input = fixture("nested-reset", false, italic), previous = new TextEncoder().encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel bold single-underline portions");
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
