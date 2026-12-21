import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0
// Emscripten, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Three physical faces, two sizes, spaced/continuous phrases, plain/single strike.
// Wrapped references retain automatic style boundaries and fitting/overflow gaps.
const reference = ["reference.json", "wrapped-reference.json"].flatMap(name => JSON.parse(readFileSync(new URL(`./fixtures/odt-spaced-strike/${name}`, import.meta.url), "utf8"))) as {
  family: string; size: number; text: string; enabled: boolean; automaticStyles?: string; pageWidth?: number; mode?: string;
  glyphs: [string, [number, number], string, number][];
  strokes: [number, number, number, number, number][];
}[];
const encode = (value: string) => new TextEncoder().encode(value);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const strike = 'style:text-line-through-style="solid"';
async function convert(body: string, properties = strike, styles = "", family = "Arial", size = 12.5, pageWidth = 612, automaticStyles = "") {
  const input = createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="P1" style:family="paragraph" style:parent-style-name="Base" style:master-page-name="Standard"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt"/><style:text-properties/></style:style>${automaticStyles}</office:automatic-styles><office:body><office:text><text:p text:style-name="P1">${body}</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles><style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="${size}pt" fo:font-weight="normal" fo:font-style="normal" fo:color="#3466A3" ${properties}/></style:style>${styles}</office:styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="${pageWidth}pt" fo:page-height="792pt" fo:margin="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`)
  });
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.ok(Math.abs(page.width - pageWidth) < 0.015, "page width rounded to ODT hundredths of a millimeter");
    assert.equal(page.height, 792);
    return page.evaluateDisplayList();
  } finally {await fs.destroy();}
}

for (const sample of reference) it(`matches recorded spaced-strike controls: ${sample.family} ${sample.size} ${sample.mode ?? sample.text} strike=${sample.enabled}`, async () => {
  const display = await convert(sample.text, sample.enabled ? strike : "", "", sample.family, sample.size, sample.pageWidth, sample.automaticStyles);
  assert.equal(display.glyphs.length, sample.glyphs.length);
  for (const [index, glyph] of display.glyphs.entries()) {
    const [character, [x, y], font, size] = sample.glyphs[index]!;
    assert.equal(glyph.unicode, character);
    assert.equal(glyph.fontName, font);
    assert.equal(glyph.fontSize, size);
    assert.deepEqual(Object.values(glyph.color).map(value => Math.round(value * 255)), [52, 102, 163]);
    assert.ok(Math.abs(glyph.matrix[4] - x) < 0.00005, `glyph ${index}: ${glyph.matrix[4]}, expected ${x}`);
    assert.ok(Math.abs(display.height - glyph.baselineY - y) < 0.00005);
  }
  assert.equal(display.paths.length, sample.strokes.length, "one stroke across ordinary spaces");
  for (const [index, path] of display.paths.entries()) {
    const [left, top, right, bottom, thickness] = sample.strokes[index]!;
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(Math.abs(start.x - left) < 0.00005);
    assert.ok(Math.abs(end.x - right) < 0.00005, `right ${end.x}, expected ${right}`);
    assert.ok(Math.abs(display.height - start.y - top) < 0.00005);
    assert.ok(Math.abs(display.height - end.y - bottom) < 0.00005);
    assert.ok(Math.abs(path.strokeWidth - thickness) < 0.00005);
    assert.deepEqual(path.strokeColor, display.glyphs[0]!.color);
  }
});

it("joins equal inherited strike spans across spaces without moving glyphs", async () => {
  const styles = `<style:style style:name="Parent" style:family="text"><style:text-properties ${strike}/></style:style><style:style style:name="Child" style:family="text" style:parent-style-name="Parent"/>`;
  const whole = await convert('<text:span text:style-name="Child">AV jolt Test</text:span>', "", styles);
  const split = await convert('<text:span text:style-name="Child">AV </text:span><text:span text:style-name="Child">jolt</text:span><text:span text:style-name="Child"> Test</text:span>', "", styles);
  assert.deepEqual(split, whole);
  assert.equal(split.paths.length, 1);
  const [start, end] = split.paths[0]!.segments;
  assert.ok(start?.kind === "move" && end?.kind === "line");
  assert.ok(Math.abs(end.x - start.x - 63.9) < 0.00005);
});

it("includes every preserved ordinary space in the physical strike width", async () => {
  const body = 'AV<text:s text:c="2"/>jolt<text:s text:c="3"/>Test';
  const marked = await convert(body, strike, "", "Courier New"), plain = await convert(body, "", "", "Courier New");
  assert.deepEqual(marked.glyphs, plain.glyphs);
  assert.equal(marked.glyphs.map(glyph => glyph.unicode).join(""), "AV  jolt   Test");
  assert.equal(marked.paths.length, 1);
  const [start, end] = marked.paths[0]!.segments;
  assert.ok(start?.kind === "move" && end?.kind === "line");
  assert.equal(end.x - start.x, 112.5, "15 physical monospace advances, including all five spaces");
});

for (const properties of ['fo:color="#FF0000"', 'fo:font-weight="bold"', 'fo:font-size="18pt"', 'style:text-line-through-style="none"'])
it(`ends a spaced strike at a real property change: ${properties}`, async () => {
  const body = 'AV <text:span text:style-name="Changed">jolt</text:span> Test';
  const styles = `<style:style style:name="Changed" style:family="text"><style:text-properties ${properties}/></style:style>`;
  const marked = await convert(body, strike, styles), plain = await convert(body, "", styles);
  assert.deepEqual(marked.glyphs, plain.glyphs);
  const firstChanged = marked.glyphs[3]!, lastChanged = marked.glyphs[6]!;
  assert.ok(marked.paths.length >= 2);
  for (const path of marked.paths) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(!(start.x < firstChanged.matrix[4] - 0.001 && end.x > lastChanged.matrix[4]), "no stroke crosses the changed run");
    if (start.x >= firstChanged.matrix[4] - 0.001 && start.x <= lastChanged.matrix[4]) {
      assert.notEqual(properties, 'style:text-line-through-style="none"');
      assert.deepEqual(path.strokeColor, firstChanged.color);
    }
  }
});

it("finishes physical strikes at line wraps", async () => {
  const marked = await convert("AV jolt Test", strike, "", "Courier New", 12.5, 144);
  const plain = await convert("AV jolt Test", "", "", "Courier New", 12.5, 144);
  assert.deepEqual(marked.glyphs, plain.glyphs);
  const baselines = [...new Set(marked.glyphs.map(glyph => glyph.baselineY))];
  assert.equal(baselines.length, 3);
  for (const [index, baseline] of baselines.entries()) {
    const paths = marked.paths.filter(path => path.segments.some(point => "y" in point && Math.abs(point.y - baseline - 2.9) < 0.00005));
    assert.equal(paths.length, 1, "fitting trailing spaces join the physical text portion");
    for (const path of paths) {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.equal(start.y, end.y);
      assert.ok(Math.abs(end.x - start.x - (index === 0 ? 22.5 : 30)) < 0.00005);
      assert.ok(Math.abs(start.x - 54.1) < 0.00005);
    }
  }
});

for (const [pageWidth, blanks, firstWidth, secondWidth] of [[145.4, 1, 22.5, 30], [145.7, 1, 22.5, 37.5], [144, 2, 30, 30]] as const)
it(`fits whole trailing blanks at the text edge (${pageWidth}pt page)`, async () => {
  const body = blanks === 1 ? "AV jolt Test" : `AV<text:s text:c="${blanks}"/>jolt Test`;
  const marked = await convert(body, strike, "", "Courier New", 12.5, pageWidth);
  const plain = await convert(body, "", "", "Courier New", 12.5, pageWidth);
  assert.deepEqual(marked.glyphs, plain.glyphs);
  assert.equal(marked.paths.length, 3);
  for (const [index, path] of marked.paths.entries()) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(Math.abs(end.x - start.x - [firstWidth, secondWidth, 30][index]!) < 0.00005, `line ${index}: ${end.x - start.x}`);
  }
});

for (const family of ["Arial", "Times New Roman", "Courier New"])
it(`leaves wrapped word-only blanks clear (${family})`, async () => {
  const marked = await convert("Test Middle End Again More Words", `${strike} style:text-line-through-mode="skip-white-space"`, "", family, 12.5, 216);
  const plain = await convert("Test Middle End Again More Words", "", "", family, 12.5, 216);
  // Strike flushing can reset text matrices at machine epsilon.
  const [markedGlyphs, plainGlyphs] = [marked, plain].map(page => page.glyphs.map(glyph => [glyph.unicode, glyph.fontName, glyph.fontSize, glyph.color,
    glyph.matrix.map(value => Math.round(value * 1e9) / 1e9)]));
  assert.deepEqual(markedGlyphs, plainGlyphs);
  assert.equal(marked.paths.length, 6, "one strike per word, with no trailing blank fragment");
  for (const glyph of marked.glyphs.filter(glyph => glyph.unicode === " ")) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    assert.ok(marked.paths.every(path => {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      return start.y < glyph.baselineY || start.y > glyph.baselineY + 5 || middle < start.x || middle > end.x;
    }));
  }
});

it("keeps a changed trailing blank separate from the preceding physical strike", async () => {
  const body = 'AV<text:span text:style-name="Changed"> </text:span>jolt Test';
  const styles = '<style:style style:name="Changed" style:family="text"><style:text-properties fo:color="#FF0000"/></style:style>';
  const marked = await convert(body, strike, styles, "Courier New", 12.5, 144);
  const plain = await convert(body, "", styles, "Courier New", 12.5, 144);
  assert.deepEqual(marked.glyphs, plain.glyphs);
  const paths = marked.paths.filter(path => path.segments.some(point => "y" in point && Math.abs(point.y - marked.glyphs[0]!.baselineY - 2.9) < 0.00005));
  assert.equal(paths.length, 2);
  assert.deepEqual(paths.map(path => path.strokeColor), [marked.glyphs[0]!.color, {r: 1, g: 0, b: 0}]);
});
