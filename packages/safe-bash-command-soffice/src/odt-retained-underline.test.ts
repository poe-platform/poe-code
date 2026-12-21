import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";
import reference from "./fixtures/odt-retained-underline.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const span = (text: string, style = "T1") => `<text:span text:style-name="${style}">${text}</text:span>`;
function fixture(family: string, mode: string, size: number, bolditalic: boolean) {
  const body = mode === "flat" ? "Test Middle End" : mode === "empty-space" ? `Test${span(" ", "Empty")}Middle End`
    : mode === "empty-word" ? `Test ${span("Middle", "Empty")} End`
    : mode === "none-space" ? `Test${span(" ", "T0")}Middle End` : mode === "none-word" ? `Test ${span("Middle", "T0")} End`
    : span("Test ", "T0") + span("Middle", "T0") + span(" End", "T0");
  const content = `<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" office:version="1.2"><office:automatic-styles><style:style style:name="P1" style:family="paragraph" style:parent-style-name="Base" style:master-page-name="Standard"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt"/><style:text-properties/></style:style>${["T1", "T0", "Empty"].map(name => `<style:style style:name="${name}" style:family="text"><style:text-properties ${name !== "Empty" ? `style:text-line-through-style="${name === "T1" ? "solid" : "none"}"` : ""}/></style:style>`).join("")}</office:automatic-styles><office:body><office:text><text:p text:style-name="P1">${body}</text:p></office:text></office:body></office:document-content>`;
  return createStoredZipArchive({mimetype: encode("application/vnd.oasis.opendocument.text"), "content.xml": encode(content),
    "styles.xml": encode(`<?xml version="1.0" encoding="UTF-8"?><office:document-styles xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" office:version="1.2"><office:styles><style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="${size}pt" fo:font-weight="${bolditalic ? "bold" : "normal"}" fo:font-style="${bolditalic ? "italic" : "normal"}" fo:color="#3466A3" style:text-underline-style="solid"/></style:style></office:styles><office:automatic-styles><style:page-layout style:name="pm1"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin-left="0.75in" fo:margin-top="0.75in" fo:margin-right="0.75in" fo:margin-bottom="0.75in"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm1"/></office:master-styles></office:document-styles>`),
    "META-INF/manifest.xml": encode("<?xml version=\"1.0\" encoding=\"UTF-8\"?><manifest:manifest xmlns:manifest=\"urn:oasis:names:tc:opendocument:xmlns:manifest:1.0\" manifest:version=\"1.2\"><manifest:file-entry manifest:full-path=\"/\" manifest:media-type=\"application/vnd.oasis.opendocument.text\"/><manifest:file-entry manifest:full-path=\"content.xml\" manifest:media-type=\"text/xml\"/><manifest:file-entry manifest:full-path=\"styles.xml\" manifest:media-type=\"text/xml\"/></manifest:manifest>")});
}

// Recorded @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0
// Emscripten, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Thirty retained-boundary targets and thirty-six exact empty/equivalent controls.
// Reference blank glyphs used to paint common underlines are not document text.
// Keep every original content glyph, including spaces, at its recorded position.
for (const sample of reference) it(`paints recorded retained underline portions: ${sample.name}`, async () => {
  const input = fixture(sample.family, sample.mode, sample.size, sample.bolditalic), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", fs, cwd: "/", env: {},
      signal: new AbortController().signal, ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf")), page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.equal(display.images.length, 0);
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "Test Middle End");
    for (const [index, glyph] of display.glyphs.entries()) {
      assert.equal(glyph.fontName, sample.font);
      assert.equal(glyph.fontSize, sample.glyphSize);
      assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]!) < 0.00005, `glyph ${index} x: ${glyph.matrix[4]} vs ${sample.x[index]}`);
      assert.ok(Math.abs(page.height - glyph.baselineY - sample.y) < 0.00005);
      assert.deepEqual(glyph.color, {r: 52 / 255, g: 102 / 255, b: 163 / 255});
    }
    assert.equal(display.paths.length, sample.strokes.length);
    for (const [index, path] of display.paths.entries()) {
      const expected = sample.strokes[index]!, [start, end] = path.segments;
      assert.equal(path.segments.length, 2);
      assert.ok(start?.kind === "move" && end?.kind === "line");
      [start.x, page.height - start.y, end.x, page.height - end.y].forEach((value, axis) =>
        assert.ok(Math.abs(value - expected.line[axis]!) < 0.00005, `stroke ${index}, axis ${axis}: ${value} vs ${expected.line[axis]}`));
      assert.ok(Math.abs(path.strokeWidth - expected.width) < 0.00005);
      assert.deepEqual(path.strokeColor, {r: 52 / 255, g: 102 / 255, b: 163 / 255});
    }
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const failure of ["input limit", "output limit", "cancellation"] as const)
it(`keeps retained underline output atomic on ${failure}`, async () => {
  const input = fixture("Arial", "none-space", 12.5, false), previous = encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel retained underline portions");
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
