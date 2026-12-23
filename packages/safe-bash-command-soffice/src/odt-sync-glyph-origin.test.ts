import assert from "node:assert/strict";
import {it} from "node:test";
import {createHash} from "node:crypto";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"';
const text = "BeforeAfter AVATAR MiWi 0123";
function document(family: string, size: number, selection = "default", properties = "", mode = "", body = `<text:p text:style-name="P1"><text:span text:style-name="T1">${text}</text:span></text:p>`, left = 72, top = 72, modeScope = "paragraph") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="P1" style:family="paragraph" ${selection === "inherited" ? 'style:parent-style-name="Parent"' : selection === "selected" ? 'style:master-page-name="Selected"' : ""}><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt" fo:text-align="left" ${modeScope === "paragraph" ? mode : ""}/></style:style><style:style style:name="T1" style:family="text"><style:text-properties fo:font-family="${family}" fo:font-size="${size}pt" style:letter-kerning="false" ${properties}/></style:style></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles><style:style style:name="Parent" style:family="paragraph" style:master-page-name="Selected"><style:paragraph-properties ${modeScope === "parent" ? mode : ""}/></style:style></office:styles><office:automatic-styles><style:page-layout style:name="Wrong"><style:page-layout-properties fo:page-width="500pt" fo:page-height="600pt" fo:margin="144pt"/></style:page-layout><style:page-layout style:name="Layout"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin-left="${left}pt" fo:margin-top="${top}pt" fo:margin-right="72pt" fo:margin-bottom="72pt" ${modeScope === "page" ? mode : ""}/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="${selection === "default" ? "Layout" : "Wrong"}"/><style:master-page style:name="Selected" style:page-layout-name="Layout"/></office:master-styles></office:document-styles>`)
  });
}
function sync(input: Uint8Array) {
  const original = input.slice(), files = new Map([["/input.odt", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.odt"), original);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0);
}

// Glyph matrices decoded from actual Matbee 2.7.2 WASM PDFs (LibreOfficeDev
// 24.8.8.0.0), with pinned fonts. No live oracle or native renderer in tests.
const recorded = [
  {family: "Arial", size: 12, font: "LiberationSans", y: 83.25, x: [72.1, 80.092, 86.764, 90.088, 96.76, 100.756, 107.428, 115.42, 118.744, 122.068, 128.74, 136.06, 144.052, 152.044, 160.036, 167.356, 175.348, 187.336, 197.332, 199.996, 211.312, 217.3, 223.972, 230.644, 237.316]},
  {family: "Arial", size: 24, font: "LiberationSans", y: 94.55, x: [72.1, 88.084, 101.428, 108.076, 121.42, 129.412, 142.756, 158.74, 165.388, 172.036, 185.38, 200.02, 216.004, 231.988, 247.972, 262.612, 278.596, 302.572, 322.564, 327.892, 350.524, 362.5, 375.844, 389.188, 402.532]},
  {family: "Courier New", size: 12, font: "LiberationMono", y: 82, x: [72.1, 79.3, 86.5, 93.7, 100.9, 108.1, 115.3, 122.5, 129.7, 136.9, 144.1, 158.5, 165.7, 172.9, 180.1, 187.3, 194.5, 208.9, 216.1, 223.3, 230.5, 244.9, 252.1, 259.3, 266.5]},
  {family: "Courier New", size: 24, font: "LiberationMono", y: 92, x: [72.1, 86.5, 100.9, 115.3, 129.7, 144.1, 158.5, 172.9, 187.3, 201.7, 216.1, 244.9, 259.3, 273.7, 288.1, 302.5, 316.9, 345.7, 360.1, 374.5, 388.9, 417.7, 432.1, 446.5, 460.9]}
];
function check(page: ReturnType<PdfDocument["getPage"]>, sample: typeof recorded[number], dx = 0, dy = 0) {
  assert.equal(page.width, 612); assert.equal(page.height, 792);
  const display = page.evaluateDisplayList(), glyphs = display.glyphs.filter(glyph => glyph.unicode.trim());
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), text.replaceAll(" ", ""));
  assert.equal(glyphs.length, sample.x.length);
  assert.equal(display.paths.length, 0); assert.equal(display.images.length, 0);
  for (const [index, glyph] of glyphs.entries()) {
    assert.equal(glyph.fontName.split("+").at(-1), sample.font);
    assert.equal(glyph.fontSize, sample.size);
    assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]! - dx) < 0.000001, `glyph ${index}: x=${glyph.matrix[4]}, expected ${sample.x[index]! + dx}`);
    assert.ok(Math.abs(page.height - glyph.baselineY - sample.y - dy) < 0.000001);
    assert.ok(Math.abs(glyph.matrix[4] - glyphs[0]!.matrix[4] - (sample.x[index]! - sample.x[0]!)) < 0.000001, "relative advance");
  }
}
for (const sample of recorded) {
  for (const selection of ["default", "selected", "inherited"]) it(`paints recorded synchronous ${sample.family} ${sample.size}pt origins with ${selection} master`, () => {
    const dx = selection === "default" ? 0 : 36, dy = selection === "default" ? 0 : 18;
    check(sync(document(sample.family, sample.size, selection, "", "", undefined, 72 + dx, 72 + dy)), sample, dx, dy);
  });
  it(`preserves the recorded command ${sample.family} ${sample.size}pt origins`, async () => {
    const fs = createMemoryFuseFileSystem(), input = document(sample.family, sample.size), original = input.slice();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
      check(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0), sample);
    } finally {await fs.destroy();}
  });
}

function outline(glyph: ReturnType<ReturnType<PdfDocument["getPage"]>["evaluateDisplayList"]>["glyphs"][number]) {
  return glyph.outline?.segments.map(segment => Object.fromEntries(Object.entries(segment).map(([key, value]) =>
    [key, typeof value === "number" ? value - glyph.matrix[key.startsWith("x") ? 4 : 5] : value])));
}
for (const sample of recorded) for (const posture of ["normal", "bold", "italic"]) it(`keeps ${sample.family} ${sample.size}pt ${posture} font outlines unchanged by the glyph paint offset`, () => {
  const properties = `fo:font-weight="${posture === "bold" ? "bold" : "normal"}" fo:font-style="${posture === "italic" ? "italic" : "normal"}" style:text-underline-style="solid" style:text-overline-style="solid" style:text-line-through-style="solid"`;
  // rl-tb is a preservation control, not a claim of Writer RTL fidelity.
  const before = sync(document(sample.family, sample.size, "inherited", properties, 'style:writing-mode="rl-tb"')).evaluateDisplayList();
  const after = sync(document(sample.family, sample.size, "inherited", properties, 'style:writing-mode="lr-tb"')).evaluateDisplayList();
  assert.ok(before.paths.length > 0);
  // Decoration origins have their own recorded-reference tests; corrected
  // underline/overline paint need not match the legacy RTL control.
  assert.equal(after.paths.length, before.paths.length);
  assert.deepEqual(after.images, before.images);
  assert.equal(after.glyphs.length, before.glyphs.length);
  assert.equal(after.glyphs.map(g => g.unicode).join(""), text);
  for (const [i, glyph] of after.glyphs.entries()) {
    const previous = before.glyphs[i]!;
    assert.equal(glyph.fontName, sample.font + (posture === "normal" ? "" : posture === "bold" ? "-Bold" : "-Italic"));
    assert.equal(glyph.fontSize, sample.size);
    assert.deepEqual([glyph.unicode, glyph.baselineY, glyph.color, glyph.matrix.slice(0, 4)],
      [previous.unicode, previous.baselineY, previous.color, previous.matrix.slice(0, 4)]);
    assert.ok(Math.abs(glyph.advanceWidth - previous.advanceWidth) < 0.000000001, "advance stays unchanged");
    const actualOutline = outline(glyph), previousOutline = outline(previous);
    assert.equal(actualOutline?.length, previousOutline?.length);
    for (const [at, segment] of (actualOutline ?? []).entries()) for (const [key, value] of Object.entries(segment)) {
      const expected = previousOutline![at]![key];
      if (typeof value === "number") assert.ok(Math.abs(value - Number(expected)) < 0.000000001, "font outline coordinate");
      else assert.equal(value, expected);
    }
    assert.ok(Math.abs(glyph.matrix[4] - previous.matrix[4] - 0.1) < 0.000001, "glyph-only paint offset");
  }
});

// Compact preservation records from b78b7c5b79 before the synchronous paint fix.
// These assert unchanged behavior, not reference fidelity for excluded scopes.
const excluded = [
  {name: "paragraph RTL", input: () => document("Arial", 12, "default", "", 'style:writing-mode="rl-tb"'), hash: "7499cb33494faab20d5104aedceef4def73ffbd09b7641257a6e02e9eb207708"},
  {name: "inherited RTL", input: () => document("Arial", 12, "inherited", "", 'style:writing-mode="rl-tb"', undefined, 72, 72, "parent"), hash: "7499cb33494faab20d5104aedceef4def73ffbd09b7641257a6e02e9eb207708"},
  {name: "page vertical", input: () => document("Arial", 12, "default", "", 'style:writing-mode="tb-rl"', undefined, 72, 72, "page"), hash: "7499cb33494faab20d5104aedceef4def73ffbd09b7641257a6e02e9eb207708"},
  {name: "intrinsic RTL", input: () => document("Arial", 12, "default", "", "", '<text:p text:style-name="P1"><text:span text:style-name="T1">אבג</text:span></text:p>'), hash: "4ca3911b2a52c1bb858d773673c7246acc1dce16702e4d0a7b28e258a444849b"},
  {name: "rotated text", input: () => document("Arial", 12, "default", 'style:text-rotation-angle="90"'), hash: "68afd76df25eff6def4aaa1e745cd3fea15403bb9873865d4e5742efda8f7c0f"},
  {name: "unsupported rotation", input: () => document("Arial", 12, "default", 'style:text-rotation-angle="270"'), hash: "7499cb33494faab20d5104aedceef4def73ffbd09b7641257a6e02e9eb207708"},
  {name: "inline note", input: () => document("Arial", 12, "default", "", "", '<text:p>A<text:note><text:note-citation>1</text:note-citation><text:note-body><text:p>Note</text:p></text:note-body></text:note>Z</text:p>'), hash: "c2128f1f3e75ca8a6e4be47953ee7b7793d0e5ad915df8efed37f85c472f1234"},
  {name: "frame text", input: () => document("Arial", 12, "default", "", "", '<draw:frame><draw:text-box><text:p text:style-name="P1"><text:span text:style-name="T1">Frame</text:span></text:p></draw:text-box></draw:frame>'), hash: "fff5870ff446cf5595f3c6647c805e233f36199705116fbd500c58e52d49f558"},
  {name: "table text", input: () => document("Arial", 12, "default", "", "", '<table:table><table:table-row><table:table-cell><text:p>Cell</text:p></table:table-cell></table:table-row></table:table>'), hash: "64192794801de9b28cb195b5a762791b7b1d6d049028913cd75d6b24c5152478"}
];
for (const sample of excluded) it(`preserves excluded ${sample.name}`, () => {
  const page = sync(sample.input()), display = page.evaluateDisplayList();
  const digest = createHash("sha256").update(JSON.stringify({width: page.width, height: page.height, display})).digest("hex");
  assert.equal(digest, sample.hash);
});

it("keeps rotated portions fixed while painting adjacent ordinary body glyphs", () => {
  const body = '<text:p text:style-name="P1">A<text:span text:style-name="T1">BC</text:span>D</text:p>';
  const before = sync(document("Arial", 12, "default", 'style:text-rotation-angle="90"', 'style:writing-mode="rl-tb"', body)).evaluateDisplayList();
  const after = sync(document("Arial", 12, "default", 'style:text-rotation-angle="90"', 'style:writing-mode="lr-tb"', body)).evaluateDisplayList();
  assert.equal(after.glyphs.map(g => g.unicode).join(""), "ABCD");
  for (const [i, glyph] of after.glyphs.entries()) {
    const previous = before.glyphs[i]!;
    if (i === 1 || i === 2) assert.deepEqual(glyph, previous);
    else {
      assert.ok(Math.abs(glyph.matrix[4] - previous.matrix[4] - 0.1) < 0.000001);
      assert.equal(glyph.baselineY, previous.baselineY);
    }
  }
});
