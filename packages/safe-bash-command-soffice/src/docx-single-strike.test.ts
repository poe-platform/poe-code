import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const document = (body: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});

// Recorded LibreOffice WASM 24.8.8.0.0 PDFs: HiMm0123, single strike.
// Centers are measured from each PDF's glyph baseline, in points.
const reference = [
  {family: "Arial", size: 12, offset: 3.1, width: 0.6},
  {family: "Arial", size: 24, offset: 6.3, width: 1.3},
  {family: "Courier New", size: 12, offset: 2.8, width: 0.8},
  {family: "Courier New", size: 24, offset: 5.6, width: 1.7},
  {family: "Times New Roman", size: 12, offset: 3.1, width: 0.7},
  {family: "Times New Roman", size: 24, offset: 6.2, width: 1.3}
];

for (const mode of ["command", "shaped", "sync"] as const) {
  async function convert(body: string) {
    const input = document(body), files = new Map([["/doc.docx", input]]);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
    let output: Uint8Array;
    if (mode === "sync") {
      const result = runSofficeCliSync(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(files.get("/doc.docx"), input);
      output = files.get("/doc.pdf")!;
    } else {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/doc.docx", input);
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
      output = await readFuseFile(fs, "/doc.pdf");
    }
    return PdfDocument.load(output).getPage(0).evaluateDisplayList();
  }
  const paragraph = (text: string) => `<w:p>${mode === "shaped" ? "<w:pPr><w:bidi/></w:pPr>" : ""}${text}</w:p>`;

  for (const {family, size, offset, width} of reference)
  for (const face of ["", "<w:b/>", "<w:i/>", "<w:b/><w:i/>"]) {
    it(`matches single-strike geometry for ${family} ${size}pt ${face || "regular"} (${mode})`, async () => {
      const properties = `<w:rFonts w:ascii="${family}"/><w:sz w:val="${size * 2}"/>${face}<w:color w:val="FF0000"/>`;
      const body = (strike: string) => paragraph(run("HiMm0123", properties + strike));
      const page = await convert(body("<w:strike/>")), control = await convert(body(""));
      assert.deepEqual(page.glyphs, control.glyphs, "striking preserves text, font, color and layout");
      assert.equal(control.paths.length, 0);
      assert.equal(page.glyphs.map(glyph => glyph.unicode).join(""), "HiMm0123");
      // Renderers can split a run into glyph strokes; every glyph must still
      // have exactly one strike, without gaps or overlapping decorations.
      for (const glyph of page.glyphs) {
        const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
        assert.equal(page.paths.filter(path => {
          const [start, end] = path.segments;
          return start?.kind === "move" && end?.kind === "line" && start.x <= middle && end.x >= middle;
        }).length, 1, glyph.unicode);
      }
      for (const path of page.paths) {
        assert.ok(Math.abs(path.strokeWidth - width) < 0.001, `width ${path.strokeWidth}, expected ${width}`);
        assert.deepEqual(path.strokeColor, {r: 1, g: 0, b: 0});
        const points = path.segments.filter(segment => segment.kind === "move" || segment.kind === "line");
        assert.equal(points.length, 2);
        for (const point of points) assert.ok(Math.abs(point.y - page.glyphs[0]!.baselineY - offset) < 0.001,
          `center ${point.y - page.glyphs[0]!.baselineY}, expected ${offset}`);
      }
    });
  }

  for (const bold of [false, true]) for (const italic of [false, true])
  it(`uses the selected Caladea face's OS/2 strike metrics (bold=${bold}, italic=${italic}, ${mode})`, async () => {
    const page = await convert(paragraph(run("Face", `<w:rFonts w:ascii="Cambria"/><w:sz w:val="48"/><w:strike/>${bold ? "<w:b/>" : ""}${italic ? "<w:i/>" : ""}`)));
    // cros-extra Caladea: 1000 units/em; regular/italic strike size 57,
    // position 280; bold/bold-italic size 76, position 290.
    for (const glyph of page.glyphs) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      assert.equal(page.paths.filter(path => {
        const [start, end] = path.segments;
        return start?.kind === "move" && end?.kind === "line" && start.x <= middle && end.x >= middle;
      }).length, 1, glyph.unicode);
    }
    for (const path of page.paths) {
      assert.equal(path.strokeWidth, bold ? 1.9 : 1.4);
      const point = path.segments[0]!;
      assert.ok("y" in point);
      assert.ok(Math.abs(point.y - page.glyphs[0]!.baselineY - 6) < 0.001);
    }
  });

  if (mode === "shaped") it("uses the resolved Arabic fallback face for single strikes", async () => {
    const page = await convert(paragraph(run("مرحبا", '<w:rFonts w:ascii="Courier New"/><w:sz w:val="24"/><w:strike/>')));
    assert.ok(page.glyphs.every(glyph => glyph.fontName.includes("DejaVu")));
    assert.equal(page.paths.length, page.glyphs.length);
    for (const path of page.paths) {
      const point = path.segments[0]!;
      assert.ok("y" in point);
      // DejaVu Sans Mono: OS/2 strike position 530 and size 102, units/em 2048.
      assert.ok(Math.abs(point.y - page.glyphs[0]!.baselineY - 2.8) < 0.001);
      assert.equal(path.strokeWidth, 0.6);
    }
  });

  it(`keeps single strikes on wrapped runs and shifted baselines (${mode})`, async () => {
    const properties = '<w:rFonts w:ascii="Courier New"/><w:b/><w:i/><w:sz w:val="40"/><w:color w:val="FF0000"/>';
    const body = (strike: string) => paragraph(run("Before ") + run("Wrapped words ".repeat(12), properties + strike) +
      run("Super", properties + strike + '<w:vertAlign w:val="superscript"/>') +
      run("Sub", properties + strike + '<w:vertAlign w:val="subscript"/>') + run(" After"));
    const page = await convert(body("<w:strike/>")), control = await convert(body(""));
    const layout = (glyphs: typeof page.glyphs) => glyphs.map(glyph => ({text: glyph.unicode,
      matrix: glyph.matrix.map(value => Math.round(value * 1000) / 1000), size: glyph.fontSize, font: glyph.fontName, color: glyph.color}));
    assert.deepEqual(layout(page.glyphs), layout(control.glyphs));
    assert.equal(control.paths.length, 0);
    assert.ok(new Set(page.glyphs.map(glyph => glyph.baselineY)).size > 3);
    for (const glyph of page.glyphs.filter(glyph => glyph.unicode.trim())) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const paths = page.paths.filter(path => {
        const points = path.segments.filter(segment => segment.kind === "move" || segment.kind === "line");
        return points.length === 2 && points[0]!.x <= middle && points[1]!.x >= middle &&
          points[0]!.y > glyph.baselineY && points[0]!.y < glyph.baselineY + glyph.fontSize / 2;
      });
      const struck = glyph.color.r === 1 && glyph.color.g === 0;
      assert.equal(paths.length, struck ? 1 : 0, glyph.unicode);
      if (struck) {
        const point = paths[0]!.segments[0]!;
        assert.ok("y" in point);
        // Writer scales 20pt scripts to 11.6pt before rounding the 720dpi strike metrics.
        assert.ok(Math.abs(point.y - glyph.baselineY - (glyph.fontSize === 20 ? 4.6 : 2.7)) < 0.001);
        assert.ok(Math.abs(paths[0]!.strokeWidth - (glyph.fontSize === 20 ? 1.4 : 0.8)) < 0.001);
      }
    }
  });
}
