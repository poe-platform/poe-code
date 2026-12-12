import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, type PdfPathSegment } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

for (const sample of ["ordinary", "linear", "literal"])
it(`matches the WASM mathematical slash control (${sample})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(sample === "linear" ? "./fixtures/math-linear-fraction.docx"
    : `./fixtures/math-slash/${sample}.docx`, import.meta.url)));
  // Actual @matbee/libreoffice-converter 2.7.2 output, retaining its embedded font.
  const expected = PdfDocument.load(readFileSync(new URL(`./fixtures/math-slash/${sample}-wasm.pdf`, import.meta.url)))
    .getPage(0).evaluateDisplayList().glyphs;
  const fs = createMemoryFuseFileSystem(), original = input.slice();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.extractText("raw").trim(), "1/2");
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "1/2");
    assert.equal(glyphs[1]!.fontName, sample === "literal" ? "LiberationSerif" : "OpenSymbol");
    for (let index = 0; index < 3; index++) {
      assert.equal(glyphs[index]!.fontSize, 12);
      assert.equal(glyphs[index]!.baselineY, glyphs[0]!.baselineY);
      assert.ok(Math.abs(glyphs[index]!.matrix[4] - glyphs[0]!.matrix[4] -
        (expected[index]!.matrix[4] - expected[0]!.matrix[4])) < 0.05, "relative glyph origins match WASM");
    }
    if (sample !== "literal") {
      const slash = glyphs[1]!, reference = expected[1]!;
      assert.ok(slash.outline && reference.outline);
      assert.equal(slash.outline.segments.length, reference.outline.segments.length);
      for (const [index, point] of slash.outline.segments.entries()) {
        const expectedPoint: PdfPathSegment = reference.outline.segments[index]!;
        assert.equal(point.kind, expectedPoint.kind);
        if ("x" in point && "x" in expectedPoint) {
          assert.ok(Math.abs(point.x - slash.matrix[4] - (expectedPoint.x - reference.matrix[4])) < 0.01);
          assert.ok(Math.abs(point.y - slash.baselineY - (expectedPoint.y - reference.baselineY)) < 0.1);
        }
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});

it("keeps division spacing across OMML run boundaries and in smaller scripts", () => {
  const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
  const layouts = [run("1/2"), run("1") + run("/") + run("2"),
    `<m:f><m:fPr><m:type m:val="lin"/></m:fPr><m:num>${run("1")}</m:num><m:den>${run("2")}</m:den></m:f>`];
  for (const script of [false, true]) {
    const placements = layouts.map(equation => {
      const xml = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p><m:oMath>' +
        (script ? `<m:sSup><m:e>${run("x")}</m:e><m:sup>${equation}</m:sup></m:sSup>` : equation) +
        '</m:oMath></w:p></w:body></w:document>';
      const files = new Map([["/input.docx", createStoredZipArchive({"word/document.xml": new TextEncoder().encode(xml)})]]);
      const result = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs.slice(script ? 1 : 0);
      assert.equal(glyphs[1]!.fontName, "OpenSymbol");
      assert.equal(glyphs[1]!.fontSize, script ? 7.2 : 12);
      return glyphs.map(glyph => [glyph.unicode, glyph.fontName, glyph.matrix[4] - glyphs[0]!.matrix[4], glyph.baselineY]);
    });
    assert.deepEqual(placements[0], placements[1]);
    assert.deepEqual(placements[0], placements[2]);
  }
});
