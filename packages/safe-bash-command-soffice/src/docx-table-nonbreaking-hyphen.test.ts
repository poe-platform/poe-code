import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";
import reference from "./fixtures/docx-table-nonbreaking-hyphen.json" with {type: "json"};

function input(xml: string) {
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(xml)});
}

function sync(xml: string) {
  const source = input(xml), original = source.slice(), files = new Map([["/input.docx", source]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.docx"), original);
  const pdf = PdfDocument.load(files.get("/output/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList().glyphs;
}

for (const sample of reference.samples) {
  it(`retains the recorded table hyphen scalar and run formatting (${sample.family})`, () => {
    const element = sync(sample.xml);
    const literal = sync(sample.xml.replace("<w:noBreakHyphen />", "<w:t>‑</w:t>"));
    assert.ok(["A‑Z", sample.referenceText].includes(element.slice(0, 3).map(g => g.unicode).join("")));
    assert.deepEqual(element, literal, "element and literal preserve the same effective content and geometry");
    const marker = element[1]!;
    assert.ok(marker.advanceWidth > 0);
    assert.ok(marker.bbox[2] > marker.bbox[0] && marker.bbox[3] > marker.bbox[1], "visible marker");
    // The reference paints ASCII '-' for logical U+2011. Only compare its
    // surrounding letters and line membership here; glyph-shape parity is separate.
    assert.equal(element[0]!.unicode + element[2]!.unicode, sample.referenceText[0]! + sample.referenceText[2]!);
    assert.equal(new Set(element.slice(0, 3).map(g => g.baselineY)).size, 1);
    for (const glyph of [element[0]!, element[2]!]) {
      assert.equal(glyph.fontName, sample.font);
      assert.equal(glyph.fontSize, 12);
    }
    assert.ok(Math.abs(792 - element[0]!.baselineY - sample.origin[1]!) < 0.001);
    for (const scalar of [" ", "-"]) {
      const control = sync(sample.xml.replace("<w:noBreakHyphen />", `<w:t xml:space="preserve">${scalar}</w:t>`));
      assert.equal(control.slice(0, 3).map(g => g.unicode).join(""), `A${scalar}Z`);
      assert.deepEqual(control.slice(3).map(g => [g.unicode, g.matrix, g.fontName, g.fontSize]), element.slice(3).map(g => [g.unicode, g.matrix, g.fontName, g.fontSize]), "following body retains its formatting and geometry");
    }
    const files = new Map([["/input.docx", input(sample.xml)]]);
    const result = runSofficeCliSync(["--convert-to", "txt", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(new TextDecoder().decode(files.get("/input.txt")).trim(), "A‑Z\nSecond body paragraph.");
  });

  it(`keeps the public command's recorded table marker (${sample.family})`, async () => {
    const fs = createMemoryFuseFileSystem(), source = input(sample.xml), original = source.slice();
    try {
      await writeFuseFile(fs, "/input.docx", source);
      let stderr = "";
      const result = await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"]),
        stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.slice(0, 3);
      assert.ok(["A‑Z", sample.referenceText].includes(glyphs.map(g => g.unicode).join("")));
      assert.ok([glyphs[0]!, glyphs[2]!].every(g => g.fontName === sample.font && g.fontSize === 12));
      assert.equal(new Set(glyphs.map(g => g.baselineY)).size, 1);
    } finally { await fs.destroy(); }
  });
}

it("keeps the buffered table hyphen with its neighbors when wrapping", () => {
  const xml = reference.samples[0]!.xml.replaceAll('w:w="6000"', 'w:w="900"')
    .replace('>A</w:t>', '>xxxx A</w:t>');
  const element = sync(xml), literal = sync(xml.replace("<w:noBreakHyphen />", "<w:t>‑</w:t>"));
  assert.deepEqual(element, literal);
  const marker = element.findIndex(g => g.unicode === "‑" || g.unicode === "-");
  assert.ok(marker > 0);
  const word = element.slice(marker - 1, marker + 2);
  assert.ok(["A‑Z", "A-Z"].includes(word.map(g => g.unicode).join("")));
  assert.equal(new Set(word.map(g => g.baselineY)).size, 1);
  assert.notEqual(word[0]!.baselineY, element[0]!.baselineY);
});
