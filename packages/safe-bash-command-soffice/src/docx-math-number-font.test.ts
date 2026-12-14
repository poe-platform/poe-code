import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

for (const mode of ["command", "async", "sync"] as const) {
  for (const size of [12, 24]) for (const surrounding of [false, true]) {
    it(`uses independent 12pt serif equation metrics (${mode}, paragraph ${size}pt, prose=${surrounding})`, async () => {
      const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
      const prose = (text: string) => `<w:r><w:rPr><w:rFonts w:ascii="Courier New"/><w:b/><w:sz w:val="${size * 2}"/></w:rPr><w:t>${text}</w:t></w:r>`;
      const input = surrounding ? createStoredZipArchive({
        "word/document.xml": new TextEncoder().encode(`<w:document ${namespace} xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>` +
          prose("Before") + '<m:oMath><m:r><m:t>12345</m:t></m:r></m:oMath>' + prose("After") + '</w:p></w:body></w:document>')
      }) : new Uint8Array(readFileSync(new URL(`./fixtures/math-number-font/math-numbers-${size}.docx`, import.meta.url)));
      const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
      const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
      let stderr = "";
      try {
        await writeFuseFile(fs, "/input.docx", input);
        const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
          : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
            signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
            stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
        assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
        const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/output/input.pdf") : files.get("/output/input.pdf")!);
        assert.equal(pdf.pageCount, 1);
        assert.equal(pdf.extractText("raw").trim(), surrounding ? "Before12345After" : "12345");
        const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
        const digits = glyphs.filter(glyph => "12345".includes(glyph.unicode));
        assert.equal(digits.map(glyph => glyph.unicode).join(""), "12345");
        assert.ok(digits.every(glyph => glyph.fontName === "LiberationSerif" && glyph.fontSize === 12),
          JSON.stringify(digits.map(glyph => [glyph.fontName, glyph.fontSize])));
        // Liberation Serif and Times digits advance 500 units/em: 6pt each at 12pt.
        // The supplied WASM PDF measures 29.99886pt for the whole number.
        for (const [index, glyph] of digits.entries()) {
          assert.ok(Math.abs(glyph.matrix[4] - digits[0]!.matrix[4] - index * 6) < 0.002);
          assert.ok(Math.abs(glyph.bbox[2] - glyph.bbox[0] - 6) < 0.002);
        }
        assert.ok(Math.abs(digits.at(-1)!.bbox[2] - digits[0]!.bbox[0] - 29.99886) < 0.01);
        if (surrounding) {
          const proseGlyphs = glyphs.filter(glyph => !"12345".includes(glyph.unicode));
          assert.equal(proseGlyphs.map(glyph => glyph.unicode).join(""), "BeforeAfter");
          assert.ok(proseGlyphs.every(glyph => glyph.fontName === "LiberationMono-Bold" && glyph.fontSize === size));
          assert.ok(Math.abs(digits[0]!.matrix[4] - (proseGlyphs[5]!.bbox[2] - 0.1)) < 0.002);
          // The outer formula reserves the last digit's 0.2pt ink border.
          assert.ok(Math.abs(proseGlyphs[6]!.matrix[4] - 0.1 - digits.at(-1)!.bbox[2] - 0.2) < 0.002);
        }
        assert.deepEqual(files.get("/input.docx"), original);
        assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      } finally { await fs.destroy(); }
    });
  }
}
