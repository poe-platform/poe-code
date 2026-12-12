import {docxRunFont} from "./docx-run-font.js";
import {docxRunWidth} from "./docx-run-size.js";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument, type PdfPlacedGlyph} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";

function localOutline(glyph: PdfPlacedGlyph) {
  return glyph.outline?.segments.map(segment => Object.fromEntries(Object.entries(segment).map(([key, value]) =>
    [key, typeof value === "number" ? Math.round((value - glyph.matrix[key.startsWith("x") ? 4 : 5]) * 1e6) / 1e6 : value])));
}

// Recorded LibreOffice WASM 24.8.8 output from @matbee/libreoffice-converter 2.7.2.
// Compare local glyph geometry, independently of the known page-offset difference.
for (const style of ["regular", "bold", "italic", "bolditalic"] as const) for (const mode of ["command", "sync"]) for (const archival of [false, true]) {
  it(`embeds Arial ${style} outlines and preserves PDF/A (${mode}, archival=${archival})`, async () => {
    const fixture = `./fixtures/arial-outlines/font-outline-arial-${style}`;
    const input = readFileSync(new URL(`${fixture}.docx`, import.meta.url));
    const standard = PdfDocument.create();
    standard.addPage().drawText("HiMm0123", {x: 0, y: 0, size: 24, font: ({regular: "Helvetica", bold: "Helvetica-Bold", italic: "Helvetica-Oblique", bolditalic: "Helvetica-BoldOblique"} as const)[style]});
    const reference = archival ? standard.getPage(0).evaluateDisplayList().glyphs : PdfDocument.load(readFileSync(new URL(`${fixture}.pdf`, import.meta.url))).getPage(0).evaluateDisplayList().glyphs;
    const args = ["--headless", "--convert-to", archival ? 'pdf:writer_pdf_Export:{"SelectPdfVersion":1}' : "pdf", "--outdir", "/", "/input.docx"];
    let output: Uint8Array;
    if (mode === "sync") {
      const files = new Map<string, Uint8Array>([["/input.docx", input]]);
      const result = runSofficeCliSync(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(files.get("/input.docx"), input);
      output = files.get("/input.pdf")!;
    } else {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/input.docx", input);
        let stderr = "";
        const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
          stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(Buffer.compare(await readFuseFile(fs, "/input.docx"), input), 0);
        output = await readFuseFile(fs, "/input.pdf");
      } finally {await fs.destroy();}
    }
    const pdf = PdfDocument.load(output), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(pdf.pageCount, 1);
    assert.equal(glyphs.map(g => g.unicode).join(""), "HiMm0123");
    assert.equal(glyphs.length, reference.length);
    for (const [index, glyph] of glyphs.entries()) {
      assert.equal(glyph.fontSize, 24);
      const prior = standard.getPage(0).evaluateDisplayList().glyphs[index]!;
      assert.ok(Math.abs(glyph.advanceWidth - prior.advanceWidth) < 0.001);
      assert.ok(Math.abs(glyph.matrix[4] - glyphs[0]!.matrix[4] - prior.matrix[4]) < 0.001);
      assert.equal(glyph.fontName.includes("LiberationSans"), !archival, glyph.fontName);
      assert.ok(glyph.outline?.segments.length);
      assert.deepEqual(localOutline(glyph), localOutline(reference[index]!));
    }
  });
}

it("keeps Arial's existing WinAnsi advances, including symbols, in every face", () => {
  for (const [bold, italic] of [[false, false], [true, false], [false, true], [true, true]] as const) {
    for (const character of "AV To HiMm0123 ¯±µ·÷ café €")
      assert.equal(docxRunWidth(character, 24, bold, italic, "Arial"), docxRunWidth(character, 24, bold, italic, "Helvetica"));
  }
});

it("keeps compatible ASCII and hAnsi aliases accepted while retaining authored Arial", () => {
  for (const alias of ["Helvetica", "Liberation Sans"]) {
    assert.equal(docxRunFont("Arial", alias), "Arial");
    assert.equal(docxRunFont(alias, "Arial"), "Arial");
  }
});
