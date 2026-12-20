import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import type {DocBlock} from "./html.js";
import {docxBidiText} from "./docx-bidi.js";
import {drawDocxBidiLine} from "./docx-bidi-pdf.js";
import measurements from "./fixtures/docx-bidi-origin/metrics.json" with {type: "json"};

// Recorded Matbee LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Direction and width rounding share the body paint offset. Mixed-run advance
// residuals remain independent. No reference runtime in tests.
for (const route of ["file", "sync", "command", "async"] as const)
for (const sample of measurements) {
  if ((route === "command" || route === "async") && !sample.name.endsWith("arial-12") && !sample.name.endsWith("latin-first-tab")) continue;
  test(`directional body paint origin: ${sample.name} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-bidi-origin/${sample.name}.docx`, import.meta.url)));
    const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    try {
      await writeFuseFile(fs, "/input.docx", input);
      let stderr = "";
      const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
        : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
          : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
      assert.equal(page.width, 612); assert.equal(page.height, 792);
      assert.equal(glyphs.length, sample.before.length);
      for (const [i, before] of sample.before.entries()) {
        const glyph = glyphs[i]!, reference = sample.reference[i]!;
        const shift = ((before.char === "א" ? 1 : 0) - (sample.direction === "rtl" ? 1 : 0)) * 0.1;
        const joinedLatin = before.char === "A" && sample.name.startsWith("bidi-mixed-origin-ltr-hebrew-first-") && !sample.name.endsWith("tab");
        const expected = joinedLatin ? reference.xy[0]! : before.xy[0]! + shift + (before.char === "א" && before.size === 18 ? 0.05 : 0);
        assert.equal(glyph.unicode, before.char);
        assert.equal(glyph.fontName.replaceAll("-", ""), before.font);
        assert.equal(glyph.fontSize, before.size);
        assert.ok(Math.abs(glyph.matrix[4] - expected) < 0.00003, `x=${glyph.matrix[4]}, expected ${expected}`);
        assert.ok(Math.abs(page.height - glyph.baselineY - before.xy[1]!) < 0.00003, "baseline/wrapping unchanged");
        // Single-glyph controls, joined LTR boundaries and LTR tabs agree with the oracle. The
        // other cases retain the independently measured advance/rounding delta.
        const residual = expected - reference.xy[0]!;
        assert.ok(Math.abs(residual) < (sample.name.includes("mixed") ? 0.022 : 0.00003));
      }
      assert.deepEqual(files.get("/input.docx"), original);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      if (route === "command" || route === "file") assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.pdf"]);
    } finally {await fs.destroy();}
  });
}

for (const direction of ["ltr", "rtl"] as const)
for (const rotation of [false, true] as const)
test(`paint adjustment preserves layout and is opt-in for shared hosts (${direction}, ${rotation ? "rotated" : "horizontal"})`, () => {
  const text = "Aא\tAא", length = new TextEncoder().encode(text).length;
  const paragraph = docxBidiText<NonNullable<DocBlock["styles"]>[number] & {length: number}>(text, [{start: 0, end: length, length, bold: false, italic: false, size: 12,
    fontFamily: "Arial", fontFamilyCs: "DejaVu Sans", ...(rotation ? {rotation} : {})}], false, new AbortController().signal, direction)!;
  const tabs = new Map([[3, 72]]), line = paragraph.line(0, length, 100, tabs);
  const layout = () => ({width: line.width, widths: Array.from({length}, (_, i) => paragraph.widthAt(i)),
    glyphs: line.glyphs.map(g => [g.x, g.y, g.advance]), anchors: Array.from({length}, (_, i) => line.anchor(i))});
  const before = layout();
  const doc = PdfDocument.create(), control = doc.addPage(), body = doc.addPage();
  drawDocxBidiLine(doc, control, line, 72, 700, 12);
  drawDocxBidiLine(doc, body, line, 72, 700, 12, 0, true);
  assert.deepEqual(layout(), before, "painting cannot alter fitting widths or tab/annotation anchors");
  assert.deepEqual(paragraph.line(0, length, 100, tabs).glyphs, line.glyphs, "subsequent line layout remains identical");
  const oldGlyphs = control.evaluateDisplayList().glyphs, newGlyphs = body.evaluateDisplayList().glyphs;
  for (const [i, glyph] of newGlyphs.entries()) {
    const old = oldGlyphs[i]!, shaped = line.glyphs[i]!;
    const expectedShift = rotation ? 0 : (glyph.unicode === "א" ? direction === "ltr" ? 0.1 : 0 : direction === "rtl" ? -0.1 : 0);
    assert.ok(Math.abs(glyph.matrix[4] - old.matrix[4] - expectedShift) < 0.000001);
    assert.equal(glyph.advanceWidth, old.advanceWidth);
    assert.equal(glyph.baselineY, old.baselineY);
    if (!rotation) assert.ok(Math.abs(old.matrix[4] - 72 - shaped.x) < 0.000001, "other hosts keep their unadjusted glyph origin");
  }
});

for (const direction of ["ltr", "rtl"] as const)
for (const autoKerning of [false, true])
test(`width rounding keeps the RTL paint origin independent of relative paint in a mixed line (${direction}, kerning ${autoKerning})`, () => {
  const text = "A" + "א".repeat(12) + "B", length = new TextEncoder().encode(text).length;
  const paragraph = docxBidiText<NonNullable<DocBlock["styles"]>[number] & {length: number}>(text, [{start: 0, end: length, length, bold: false, italic: false, size: 12, fontFamily: "Arial", fontFamilyCs: "DejaVu Sans", autoKerning}], false, new AbortController().signal, direction)!;
  const line = paragraph.line(0, length);
  const before = structuredClone({width: line.width, positions: line.glyphs.map(g => [g.x, g.y, g.advance]), anchors: [line.anchor(0), line.anchor(1), line.anchor(25)]});
  const doc = PdfDocument.create(), control = doc.addPage(), body = doc.addPage();
  drawDocxBidiLine(doc, control, line, 72, 700, 12);
  drawDocxBidiLine(doc, body, line, 72, 700, 12, 0, true);
  const old = control.evaluateDisplayList().glyphs, painted = body.evaluateDisplayList().glyphs;
  for (const [i, glyph] of painted.entries()) {
    const shift = (glyph.unicode === "א" ? 0.15 : 0) - (direction === "rtl" ? 0.1 : 0);
    assert.ok(Math.abs(line.glyphs[i]!.bidiOriginOffset! - shift) < 0.000001);
    assert.ok(Math.abs(glyph.matrix[4] - old[i]!.matrix[4] - shift - (line.glyphs[i]!.bodyPaintOffset ?? 0)) < 0.000001);
    assert.equal(glyph.fontName, old[i]!.fontName);
    assert.equal(glyph.fontSize, old[i]!.fontSize);
    assert.equal(glyph.baselineY, old[i]!.baselineY);
    assert.ok(Math.abs(glyph.advanceWidth - old[i]!.advanceWidth) < 0.000001);
  }
  assert.deepEqual({width: line.width, positions: line.glyphs.map(g => [g.x, g.y, g.advance]), anchors: [line.anchor(0), line.anchor(1), line.anchor(25)]}, before);
  assert.equal(line.width, 112.265625, "neighboring Latin runs keep their raw fitting positions");
});

for (const properties of [{characterSpacing: 1}, {horizontalScale: 80}, {rotation: true}])
test(`keeps specialized RTL positioning separate: ${JSON.stringify(properties)}`, () => {
  const text = "א".repeat(12), length = new TextEncoder().encode(text).length;
  const paragraph = docxBidiText(text, [{start: 0, length, bold: false, italic: false, size: 12, fontFamilyCs: "DejaVu Sans", ...properties}], false, new AbortController().signal)!;
  for (const glyph of paragraph.line(0, length).glyphs) assert.equal(glyph.bidiOriginOffset, 0.1);
});
