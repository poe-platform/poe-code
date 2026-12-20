import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
async function convert(family: string, size: number, underline: string, suffix: boolean, route: "command" | "sync") {
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}"><w:body><w:p><w:r><w:t>HH HH</w:t></w:r>${suffix ? '<w:r><w:rPr><w:u w:val="none"/><w:vertAlign w:val="baseline"/></w:rPr><w:t>Plain</w:t></w:r>' : ""}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>`,
    "word/styles.xml": `<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/><w:u w:val="${underline}"/><w:vertAlign w:val="baseline"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`
  }).map(([name, value]) => [name, new TextEncoder().encode(value)])));
  const original = input.slice(), args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  let bytes: Uint8Array;
  if (route === "sync") {
    const files = new Map([["/input.docx", input]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    bytes = files.get("/output/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(value) {stderr += new TextDecoder().decode(value);}}});
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      bytes = await readFuseFile(fs, "/output/input.pdf");
    } finally { await fs.destroy(); }
  }
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  assert.equal(pdf.getPage(0).width, 612);
  assert.equal(pdf.getPage(0).height, 792);
  return pdf.getPage(0).evaluateDisplayList();
}

// Recorded LibreOffice WASM 24.8.8.0.0 / Matbee 2.7.2. Word mode uses
// positioned word spans; single mode also covers the intervening space.
const references = [
  {family: "Arial", size: 12, baseline: 708.75, offset: 1.3, thickness: 0.6, width: 17.3, second: 110.75, single: 38,
    glyphs: [90.1, 98.764, 110.752, 119.416, 128.1, 136.092, 138.756, 145.428, 148.092]},
  {family: "Courier New", size: 24, baseline: 700, offset: 3.7, thickness: 1.7, width: 28.8, second: 133.3, single: 72,
    glyphs: [90.1, 104.5, 133.3, 147.7, 162.1, 176.5, 190.9, 205.3, 219.7]}
] as const;
for (const route of ["command", "sync"] as const)
for (const reference of references)
for (const mode of ["isolated words", "isolated single", "uniform words"] as const)
it(`positions ${reference.family} ${mode} spans without moving glyphs (${route})`, async () => {
  const suffix = mode !== "uniform words", words = mode !== "isolated single";
  const actual = await convert(reference.family, reference.size, words ? "words" : "single", suffix, route);
  const plain = await convert(reference.family, reference.size, "none", suffix, route);
  assert.deepEqual(actual.glyphs, plain.glyphs, "decoration preserves complete glyph records");
  assert.equal(plain.paths.length, 0);
  const glyphs = actual.glyphs.filter(glyph => glyph.unicode.trim());
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), suffix ? "HHHHPlain" : "HHHH");
  for (const [index, glyph] of glyphs.entries()) {
    assert.ok(Math.abs(glyph.matrix[4] - reference.glyphs[index]!) < 0.000016, `glyph ${index}: ${glyph.matrix[4]}`);
    assert.equal(glyph.baselineY, reference.baseline);
    assert.equal(glyph.fontSize, reference.size);
  }
  assert.equal(actual.paths.length, words ? 2 : 1, "one positioned stroke per word, with no gap or suffix stroke");
  for (const [index, path] of actual.paths.entries()) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    // The established uniform path retains a sub-device glyph advance.
    const left = index ? mode === "uniform words" ? reference.glyphs[2] : reference.second : 90.1;
    assert.ok(Math.abs(start.x - left) < 0.000016, `start ${start.x}, expected ${left}`);
    assert.ok(Math.abs(end.x - left - (words ? reference.width : reference.single)) < 0.000016, `end ${end.x}`);
    assert.ok(Math.abs(start.y - reference.baseline + reference.offset) < 1e-6);
    assert.equal(end.y, start.y);
    assert.equal(path.strokeWidth, reference.thickness);
    assert.equal(path.strokeMatrix?.[5], reference.baseline, "serialize relative to the text baseline");
  }
});
