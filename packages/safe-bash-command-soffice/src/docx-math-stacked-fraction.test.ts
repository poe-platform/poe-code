import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const fraction = (num: string, den: string) => `<m:f><m:num>${num}</m:num><m:den>${den}</m:den></m:f>`;

// Recorded from @matbee/libreoffice-converter@2.7.2's LibreOffice WASM PDFs.
// Coordinates below are points from the top of the 792pt page.
const geometryControls = {reverse: ["2", "1"], descenders: ["g", "p"], unequal: ["1", "88"]} as const;

for (const sample of ["digits", "variables", "nested", "function", "reverse", "descenders", "unequal", "24pt prose", "scripts"] as const)
it(`preserves stacked fraction sizes and vertical spacing (${sample})`, async () => {
  const generated = sample === "24pt prose" || sample === "scripts";
  const control = sample in geometryControls ? geometryControls[sample as keyof typeof geometryControls] : undefined;
  const input = control ? createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p><m:oMath>' +
    fraction(run(control[0]), run(control[1])) + '</m:oMath></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
    '<w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>')}) : generated ? createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
    '<w:r><w:rPr><w:sz w:val="48"/></w:rPr><w:t>Before</w:t></w:r><m:oMath>' +
    (sample === "scripts" ? fraction(`<m:sSubSup><m:e>${run("x")}</m:e><m:sub>${run("1")}</m:sub><m:sup>${run("2")}</m:sup></m:sSubSup>`, run("y"))
      : fraction(fraction(run("x"), run("y")), run("z"))) +
    '</m:oMath></w:p></w:body></w:document>')})
    : new Uint8Array(readFileSync(new URL(`./fixtures/math-stacked-fraction/math-${sample === "function" ? "function-fraction" : `stacked-fraction-${sample}`}.docx`, import.meta.url)));
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    const display = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf")).getPage(0).evaluateDisplayList();
    const glyphs = generated ? display.glyphs.slice(6) : display.glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), {digits: "12", variables: "xy", nested: "123", function: "cosxy", reverse: "21", descenders: "gp", unequal: "188", "24pt prose": "xyz", scripts: "x12y"}[sample]);
    // Attached LibreOffice WASM PDFs retain 12pt at every fraction depth.
    for (const glyph of glyphs) {
      const script = sample === "scripts" && "12".includes(glyph.unicode);
      assert.ok(Math.abs(glyph.fontSize - (script ? 7.2 : 12)) < 0.001, `${glyph.unicode}: ${glyph.fontSize}pt`);
      assert.equal(glyph.fontName, "xyzgp".includes(glyph.unicode) ? "LiberationSerif-Italic" : "LiberationSerif");
    }
    if (generated) assert.ok(display.glyphs.slice(0, 6).every(g => g.fontSize === 24));
    assert.equal(display.paths.length, sample === "nested" || sample === "24pt prose" ? 2 : 1);
    if (sample !== "scripts") {
      const operands = sample === "function" ? glyphs.slice(3) : glyphs;
      for (let i = 1; i < operands.length; i++) {
        if (sample === "unequal" && i === 2) continue;
        assert.ok(operands[i - 1]!.bbox[1] > operands[i]!.bbox[3], "stacked operands do not overlap");
      }
      if (!generated) {
        for (const [i, operand] of operands.entries()) {
          const expected = 82.75 + Math.min(i, sample === "nested" ? 2 : 1) * 15.1;
          assert.ok(Math.abs(792 - operand.baselineY - expected) < 0.1,
            `${operand.unicode} baseline: ${792 - operand.baselineY}, expected ${expected}`);
        }
        for (const [i, path] of display.paths.entries()) {
          const expected = 86.25 + i * 15.1;
          for (const point of path.segments) if (point.kind === "move" || point.kind === "line") {
            assert.ok(Math.abs(792 - point.y - expected) < 0.1, `bar center: ${792 - point.y}, expected ${expected}`);
          }
        }
        if (sample === "function") assert.ok(Math.abs(792 - glyphs[0]!.baselineY - 89.6) < 0.1, "function aligns to the fraction axis");
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});
