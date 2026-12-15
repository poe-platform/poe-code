import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, parseTrueTypeFont } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { docxEmbeddedFont, docxFitWidth } from "./docx-pdf-font.js";
import reference from "./fixtures/docx-dejavu-widths/reference.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Widths come from the PDF font
// dictionaries; origins and baselines come from its text trace. Pixel digests
// record full-page RGB renders at 144/288 DPI for ad-hoc verification.
const text = "AgAAAAiiiiMixAb12";
for (const route of ["sync", "file", "async", "command"] as const)
for (const sample of reference.positions)
if (route === "sync" || route === "file" || sample.size === 24 && sample.style === "bold")
it(`matches DejaVu Sans ${sample.size}pt ${sample.style} PDF widths (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-dejavu-widths/${sample.id}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    assert.equal(glyphs.map(g => g.unicode).join(""), text.repeat(3));
    const widths: Record<string, number> = reference.widths[sample.style as keyof typeof reference.widths];
    for (const [index, glyph] of glyphs.entries()) {
      assert.equal(glyph.fontName, sample.font);
      assert.equal(glyph.fontSize, sample.size);
      assert.ok(Math.abs(glyph.advanceWidth * 1000 / sample.size - widths[glyph.unicode]!) < 0.000001,
        `${glyph.unicode}: PDF width ${glyph.advanceWidth * 1000 / sample.size}, recorded ${widths[glyph.unicode]}`);
      // The independent 8pt regular/italic TJ quantization discrepancy is at
      // most 0.008pt; it must not be hidden by changing the font widths.
      const tolerance = sample.size === 8 && (sample.style === "regular" || sample.style === "italic") ? 0.0081 : 0.0001;
      assert.ok(Math.abs(glyph.matrix[4] - sample.x[index % text.length]!) < tolerance,
        `glyph ${index}: X ${glyph.matrix[4]}, recorded ${sample.x[index % text.length]}`);
      assert.ok(Math.abs(page.height - glyph.baselineY - sample.baselines[Math.floor(index / text.length)]!) < 0.0001);
    }
  } finally {await fs.destroy();}
});

for (const [style, fallback] of [["Regular", "Unicode"], ["Bold", "UnicodeBold"], ["Italic", "UnicodeItalic"], ["BoldItalic", "UnicodeBoldItalic"]] as const)
it(`isolates DejaVu Sans ${style} paint widths from layout and complex-script metrics`, () => {
  const layout = docxEmbeddedFont(style, "DejaVu Sans"), original = parseTrueTypeFont(layout.bytes);
  const paint = docxEmbeddedFont(style, "DejaVu Sans", true);
  assert.notEqual(paint, layout);
  assert.deepEqual(paint.bytes, layout.bytes, "embedded font bytes are unchanged");
  assert.equal(docxEmbeddedFont(fallback), layout, "general fallback retains the original font");
  assert.equal(docxEmbeddedFont(fallback, "DejaVu Sans", true), layout, "explicit shaping faces bypass simple-script paint widths");
  for (const char of text + "אب") {
    const cp = char.codePointAt(0)!, gid = original.getGlyphId(cp);
    assert.equal(layout.getGlyphId(cp), gid);
    assert.equal(layout.getAdvanceWidthUnits(gid), original.getAdvanceWidthUnits(gid));
    assert.equal(layout.getAdvanceWidth1000(cp), original.getAdvanceWidth1000(cp));
  }
  for (const size of [8, 12, 24]) {
    const expected = [...text].reduce((width, char) => width + original.getAdvanceWidthUnits(original.getGlyphId(char.codePointAt(0)!)) * size / original.unitsPerEm, 0);
    assert.equal(docxFitWidth(text, size, style.includes("Bold"), style.includes("Italic"), "DejaVu Sans"), expected);
  }
  for (const family of [undefined, "Noto Sans", "NotoSerif", "Caladea", "Courier"] as const) {
    assert.equal(docxEmbeddedFont(style, family, true), docxEmbeddedFont(style, family), `${family}: unrelated paint metrics are unchanged`);
  }
});
