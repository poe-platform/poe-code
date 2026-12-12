import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2 WASM PDFs: 12pt base,
// 7.2pt right scripts (including fraction operands), 0.35pt fraction rules.
// Discard only floating-point transform noise (1e-9pt), not size differences.
// Nested effective sizes are 12, 7.2, 4.3, 2.6, 2.6pt on the PDF device.
for (const [name, text] of [
  ["math-script-next-right-sub-simple", "x1"],
  ["math-script-next-right-sup-simple", "x2"],
  ["math-script-next-right-both-simple", "x12"],
  ["math-fraction-rule-next-right-sub", "x12"],
  ["math-fraction-rule-next-right-sup", "x12"],
  ["math-right-script-adjacent-nested-sub", "01234"],
  ["math-right-script-adjacent-nested-sup", "01234"],
  ["math-right-script-adjacent-nested-alternating", "01234"]
]) it(`matches Writer right-script font sizes through the command: ${name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/math-right-scripts/${name}.docx`, import.meta.url)));
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    const display = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf")).getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), text);
    assert.deepEqual(display.glyphs.map(glyph => Number(glyph.fontSize.toFixed(9))),
      name!.includes("nested") ? [12, 7.2, 4.3, 2.6, 2.6] : [12, ...Array(text!.length - 1).fill(7.2)]);
    if (name!.includes("fraction")) {
      assert.equal(display.paths.length, 1);
      assert.ok(Math.abs(display.paths[0]!.strokeWidth - 0.35) < 0.011);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally { await fs.destroy(); }
});

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
for (const mode of ["async", "sync"])
for (const kind of ["sub", "sup", "alternating"])
for (const wordSize of [24, 48])
it(`stops shrinking nested right scripts (${kind}) below Writer's base-size/3 threshold (${mode}, Word size ${wordSize})`, async () => {
  // Word run/paragraph sizes leave the independent 12pt math base unchanged.
  // SmSubSupNode::Arrange scales only when the parent exceeds base/3:
  // PDF output: 12 → 7.2 → 4.3 → 2.6 → 2.6 (not a clamp to 4pt).
  let equation = `<m:r><w:rPr><w:sz w:val="${wordSize}"/></w:rPr><m:t>4</m:t></m:r>`;
  for (const digit of ["3", "2", "1", "0"]) {
    const script = kind === "alternating" ? Number(digit) % 2 ? "sup" : "sub" : kind;
    const tag = script === "sub" ? "sSub" : "sSup";
    equation = `<m:${tag}><m:e>${run(digit)}</m:e><m:${script}>${equation}</m:${script}></m:${tag}>`;
  }
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' + `<w:pPr><w:rPr><w:sz w:val="${wordSize}"/></w:rPr></w:pPr><m:oMath>` + equation + '</m:oMath></w:p></w:body></w:document>')});
  const files = new Map([["/input.docx", input]]), args = ["--convert-to", "pdf", "/input.docx"];
  const result = mode === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "01234");
  assert.deepEqual(glyphs.map(glyph => Number(glyph.fontSize.toFixed(9))), [12, 7.2, 4.3, 2.6, 2.6]);
  assert.deepEqual(files.get("/input.docx"), input);
});
