import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

for (const mode of ["command", "async", "sync"] as const)
for (const size of [12, 24]) for (const prose of [false, true]) {
  it(`centers independent equations in ${size}pt text (${mode}, prose=${prose})`, async () => {
    const name = prose ? `math-inline-prose${size}` : `math-numbers-${size}`;
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/math-number-font/${name}.docx`, import.meta.url)));
    const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
          stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      const digits = glyphs.filter(glyph => "12345".includes(glyph.unicode));
      assert.ok(digits.every(glyph => glyph.fontSize === 12 && glyph.fontName === "LiberationSerif"));
      // Independent LibreOffice WASM references, in PDF points (0.05pt permits twip rounding).
      const expected = prose ? size === 12 ? 0.274 : 4.676 : size === 12 ? 82.976 : 89.874;
      const actual = prose ? digits[0]!.baselineY - glyphs[0]!.baselineY : 792 - digits[0]!.baselineY;
      assert.ok(Math.abs(actual - expected) < 0.05, `${actual} versus ${expected}`);
      assert.deepEqual(files.get("/input.docx"), original);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    } finally { await fs.destroy(); }
  });
}

for (const convert of [runSofficeCliSync, runSofficeCli])
for (const rule of ["exact", "atLeast"]) {
  it(`keeps mixed-size prose and radicals in ${rule} line boxes (${convert.name})`, async () => {
    const offsets: number[] = [];
    for (const size of [12, 24, 36]) {
      const prose = (text: string, points: number) => `<w:r><w:rPr><w:sz w:val="${points * 2}"/></w:rPr><w:t>${text}</w:t></w:r>`;
      const line = prose("Before", size) + '<m:oMath><m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e><m:r><m:t>9</m:t></m:r></m:e></m:rad></m:oMath>' + prose("After", 12);
      const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p>' +
        `<w:pPr><w:spacing w:line="1000" w:lineRule="${rule}"/></w:pPr>${line}<w:r><w:br/></w:r>${line}</w:p></w:body></w:document>`)});
      const files = new Map([["/input.docx", input]]);
      const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      const display = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Before√9AfterBefore√9After");
      const [first, second] = [display.glyphs.slice(0, 13), display.glyphs.slice(13)];
      assert.ok(Math.abs(first[0]!.baselineY - second[0]!.baselineY - 50) < 0.002);
      assert.equal(first[0]!.baselineY, first[8]!.baselineY, "mixed-size prose shares its baseline");
      assert.equal(first[7]!.fontSize, 12, "radicand retains independent equation size");
      offsets.push(first[7]!.baselineY - first[0]!.baselineY);
      assert.equal(display.paths.length, 2);
      const overbar = display.paths[0]!.segments.filter(segment => segment.kind === "move" || segment.kind === "line");
      assert.ok(overbar.every(point => point.y > first[7]!.bbox[3]), "radical moves with its radicand");
      assert.deepEqual(files.get("/input.docx"), input);
    }
    assert.ok(offsets[1]! - offsets[0]! > 4 && offsets[2]! - offsets[1]! > 4, "placement follows surrounding metrics beyond the supplied sizes");
  });
}

it("retains a bare equation's inherited serif paragraph metrics across conversion routes", async () => {
  const input = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><w:body><w:p><m:oMath><m:r><m:t>12345</m:t></m:r></m:oMath></w:p></w:body></w:document>'),
    "word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="72"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>')
  });
  const baselines: number[] = [];
  for (const convert of [runSofficeCliSync, runSofficeCli]) {
    const files = new Map([["/input.docx", input]]);
    const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
    assert.ok(glyphs.every(glyph => glyph.fontSize === 12));
    baselines.push(glyphs[0]!.baselineY);
  }
  assert.ok(Math.abs(baselines[0]! - baselines[1]!) < 0.002, JSON.stringify(baselines));
});
