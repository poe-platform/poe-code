import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document({font = "Courier New", weight = "normal", italic = "normal", text = "FOOTER marker", left = 54, right = 54, bottom = 54, alignment = "left", paragraphMode = "", pageMode = "", decoration = ""} = {}) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Body" style:family="paragraph" style:master-page-name="Standard"><style:text-properties fo:font-family="Arial" fo:font-size="11pt"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="Body">BODY marker</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles><style:style style:name="Parent" style:family="paragraph"><style:paragraph-properties ${paragraphMode ? `style:writing-mode="${paragraphMode}"` : ""}/></style:style><style:style style:name="Footer" style:family="paragraph" style:parent-style-name="Parent"><style:paragraph-properties fo:text-align="${alignment}" fo:margin-top="0pt" fo:margin-bottom="0pt"/><style:text-properties fo:font-size="12pt" fo:font-family="${font}" fo:font-weight="${weight}" fo:font-style="${italic}" ${decoration}/></style:style></office:styles><office:automatic-styles><style:page-layout style:name="Layout"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin-left="${left}pt" fo:margin-right="${right}pt" fo:margin-top="54pt" fo:margin-bottom="${bottom}pt" ${pageMode ? `style:writing-mode="${pageMode}"` : ""}/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Layout"><style:footer><text:p text:style-name="Footer">${text}</text:p></style:footer></style:master-page></office:master-styles></office:document-styles>`)
  });
}

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf")), page = pdf.getPage(0);
    assert.equal(pdf.pageCount, 1);
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    const display = page.evaluateDisplayList();
    return {footer: display.glyphs.filter(g => g.baselineY < 150), body: display.glyphs.filter(g => g.baselineY > 150), paths: display.paths};
  } finally {await fs.destroy();}
}

// Recorded Matbee converter 2.7.2 / LibreOfficeDev 24.8.8.0.0 Emscripten:
// all six ordinary footers begin at x=54.1pt. Courier New 12 embeds
// LiberationMono with 7.2pt advances and baseline 733.85pt from page top.
// A +0.1pt glyph-only translation matched its footer pixels at 144/288/576dpi.
// Other families isolate the same origin without asserting their separate widths.
for (const sample of [
  {font: "Courier New", baseline: 733.85},
  {font: "Arial", baseline: 735.1},
  {font: "Arial", text: "iiii WWWW AVATAR", baseline: 735.1},
  {font: "Arial", weight: "bold", baseline: 735.1},
  {font: "Arial", italic: "italic", baseline: 735.1},
  {font: "Times New Roman", baseline: 735.05}
]) it(`paints the recorded ODT footer origin: ${JSON.stringify(sample)}`, async () => {
  const {footer, body} = await convert(document(sample));
  assert.equal(footer.map(g => g.unicode).join(""), sample.text ?? "FOOTER marker");
  assert.ok(Math.abs(footer[0]!.matrix[4] - 54.1) < 0.0001);
  assert.ok(footer.every(g => Math.abs(792 - g.baselineY - sample.baseline) < 0.0001 && g.fontSize === 12));
  assert.equal(body.map(g => g.unicode).join(""), "BODY marker");
  assert.ok(Math.abs(body[0]!.matrix[4] - 54.1) < 0.0001);
  assert.ok(body.every(g => Math.abs(792 - g.baselineY - 64.3) < 0.0001));
  if (sample.font === "Courier New") for (const [index, glyph] of footer.entries()) {
    assert.equal(glyph.fontName, "LiberationMono");
    assert.ok(Math.abs(glyph.matrix[4] - (54.1 + index * 7.2)) < 0.0001);
  }
});

// Recorded with the same WASM build above: two print widths distinguish
// inclusive right alignment from integer half-glue centering. The authored
// 72.02pt margin imports as 1441 twips (72.05pt), independently of paint.
for (const [left, origins] of [[54, [54.1, 259.3, 464.55]], [72.02, [72.15, 268.35, 464.55]]] as const)
for (const [index, alignment] of ["left", "center", "right"].entries())
it(`matches recorded Courier footer ${alignment} at left margin ${left}`, async () => {
  const {footer, body} = await convert(document({left, alignment}));
  assert.equal(footer.map(g => g.unicode).join(""), "FOOTER marker");
  for (const [i, glyph] of footer.entries()) {
    assert.equal(glyph.fontName, "LiberationMono");
    assert.equal(glyph.fontSize, 12);
    assert.ok(Math.abs(glyph.matrix[4] - origins[index]! - i * 7.2) < 0.0001,
      `glyph ${i}: ${glyph.matrix[4]}, expected ${origins[index]! + i * 7.2}`);
    assert.ok(Math.abs(glyph.advanceWidth - 7.2) < 0.0001);
    assert.ok(Math.abs(glyph.baselineY - 58.15) < 0.0001);
  }
  assert.equal(body.map(g => g.unicode).join(""), "BODY marker");
  assert.ok(Math.abs(body[0]!.matrix[4] - origins[0]) < 0.0001);
  assert.ok(body.every(g => Math.abs(792 - g.baselineY - 64.3) < 0.0001));
});

it("preserves ODT direction admission and independent decoration origins", async () => {
  const decoration = 'style:text-underline-style="solid" style:text-line-through-style="solid"';
  const omitted = await convert(document({decoration}));
  for (const property of ["paragraphMode", "pageMode"] as const) {
    assert.deepEqual(await convert(document({decoration, [property]: "lr-tb"})), omitted);
    for (const mode of ["rl-tb", "tb-rl"]) {
      // These writing modes remain on their existing path until imported for layout.
      const control = await convert(document({decoration, [property]: mode}));
      assert.equal(control.paths.length, omitted.paths.length);
      for (const [i, path] of control.paths.entries()) {
        const original = omitted.paths[i]!;
        assert.deepEqual({...path, segments: [], strokeMatrix: undefined}, {...original, segments: [], strokeMatrix: undefined});
        assert.ok(path.strokeMatrix && original.strokeMatrix);
        for (const [component, value] of path.strokeMatrix.entries()) {
          assert.ok(Math.abs(original.strokeMatrix[component]! - value - (component === 4 ? 0.1 : 0)) < 0.0001);
        }
        assert.equal(path.segments.length, original.segments.length);
        for (const [j, segment] of path.segments.entries()) {
          const before = original.segments[j]!;
          assert.ok((segment.kind === "move" || segment.kind === "line") && (before.kind === "move" || before.kind === "line"));
          assert.equal(segment.kind, before.kind);
          assert.equal(segment.y, before.y);
          assert.ok(Math.abs(before.x - segment.x - 0.1) < 0.0001, "ordinary decorations follow the layout draw origin");
        }
      }
      assert.equal(control.footer.length, omitted.footer.length);
      for (const [i, glyph] of control.footer.entries()) {
        assert.ok(Math.abs(omitted.footer[i]!.matrix[4] - glyph.matrix[4] - 0.1) < 0.0001);
        assert.equal(omitted.footer[i]!.baselineY, glyph.baselineY);
        assert.ok(Math.abs(omitted.footer[i]!.advanceWidth - glyph.advanceWidth) < 0.0001);
      }
    }
  }
});

// Metamorphic controls, not additional oracle samples: paragraph adjustment
// must translate physical glyphs and decorations together, retaining their
// independent widths, the 0.1pt device origin, and the unchanged body.
for (const font of ["Courier New", "Arial", "Times New Roman"])
it(`retains ${font} footer paint and decoration widths while aligning`, async () => {
  const decoration = 'style:text-underline-style="solid" style:text-line-through-style="solid"';
  const left = await convert(document({font, decoration, text: "iiii WWWW AVATAR"}));
  assert.equal(left.paths.length, 2);
  for (const alignment of ["center", "right"]) {
    const aligned = await convert(document({font, decoration, text: "iiii WWWW AVATAR", alignment}));
    assert.deepEqual(aligned.body, left.body);
    const shift = aligned.footer[0]!.matrix[4] - left.footer[0]!.matrix[4];
    assert.ok(shift > 0);
    assert.equal(aligned.footer.length, left.footer.length);
    for (const [i, glyph] of aligned.footer.entries()) {
      const original = left.footer[i]!;
      assert.equal(glyph.unicode, original.unicode);
      assert.equal(glyph.fontName, original.fontName);
      assert.equal(glyph.fontSize, original.fontSize);
      assert.equal(glyph.baselineY, original.baselineY);
      assert.ok(Math.abs(glyph.advanceWidth - original.advanceWidth) < 0.000001);
      assert.ok(Math.abs(glyph.matrix[4] - original.matrix[4] - shift) < 0.000001);
    }
    assert.equal(aligned.paths.length, left.paths.length);
    for (const [i, path] of aligned.paths.entries()) {
      const original = left.paths[i]!;
      assert.equal(path.strokeWidth, original.strokeWidth);
      assert.deepEqual(path.strokeColor, original.strokeColor);
      assert.equal(path.segments.length, original.segments.length);
      for (const [j, segment] of path.segments.entries()) {
        const before = original.segments[j]!;
        assert.ok((segment.kind === "move" || segment.kind === "line") && (before.kind === "move" || before.kind === "line"));
        assert.equal(segment.kind, before.kind);
        assert.equal(segment.y, before.y);
        assert.ok(Math.abs(segment.x - before.x - shift) < 0.000001);
      }
    }
  }
});
