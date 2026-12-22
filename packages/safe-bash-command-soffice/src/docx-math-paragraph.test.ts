import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const math = "http://schemas.openxmlformats.org/officeDocument/2006/math";
const properties = '<m:oMathParaPr><m:jc m:val="center"/></m:oMathParaPr>';
const archive = (paragraph: string, namespace = math) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
  `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="${namespace}"><w:body><w:p>` +
  `<m:oMathPara>${paragraph}<m:oMath><m:r><m:t>123</m:t></m:r></m:oMath></m:oMathPara></w:p></w:body></w:document>`)});

for (const convert of [runSofficeCli, runSofficeCliSync]) {
  for (const name of ["math-original", "math-control"]) it(`renders centered equations and every matrix cell (${convert.name}, ${name})`, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/math-paragraph/${name}.docx`, import.meta.url)));
    const original = input.slice(), files = new Map([["/input.docx", input]]);
    const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const cells = [..."αβγδ"].map(text => glyphs.find(g => g.unicode === text)!);
    assert.ok(cells.every(Boolean), "all four matrix cells are painted");
    assert.equal(cells[0]!.baselineY, cells[1]!.baselineY);
    assert.equal(cells[2]!.baselineY, cells[3]!.baselineY);
    assert.ok(cells[0]!.baselineY > cells[2]!.baselineY);
    assert.ok(cells[0]!.matrix[4] < cells[1]!.matrix[4]);
    assert.ok(cells[2]!.matrix[4] < cells[3]!.matrix[4]);
    assert.ok(cells.every(g => g.bbox[0] > 275 && g.bbox[2] < 335), "matrix stays centered");
    const text = pdf.extractText("raw");
    for (const expected of ["Algebra at the Comedy Club", "Przykład: suma", "Reference", "α", "β", "γ", "δ", "√", "∑"])
      assert.ok(text.includes(expected), expected);
    assert.deepEqual(files.get("/input.docx"), original);
  });

  it(`centers explicit, empty, aliased and Strict paragraph properties (${convert.name})`, async () => {
    let control;
    for (const [paragraph, namespace] of [
      ["", math], [properties, math], ["<m:oMathParaPr/>", math],
      [`<q:oMathParaPr xmlns:q="${math}"><q:jc q:val="center"/></q:oMathParaPr>`, math],
      [properties, "http://purl.oclc.org/ooxml/officeDocument/math"]
    ]) {
      const input = archive(paragraph!, namespace), files = new Map([["/input.docx", input]]);
      const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      const display = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList();
      assert.equal(display.glyphs.map(g => g.unicode).join(""), "123");
      assert.ok(Math.abs((display.glyphs[0]!.bbox[0] + display.glyphs.at(-1)!.bbox[2]) / 2 - 306) < 2);
      control ??= display;
      assert.deepEqual(display, control);
      assert.deepEqual(files.get("/input.docx"), input);
    }
  });

  for (const paragraph of [
    properties.replace("center", "right"), properties.replace("center", "invalid"),
    properties.replace('m:val="center"', ""), properties.replace("m:val", "val"),
    properties.replace("<m:jc", '<m:jc xmlns:m="urn:foreign"'),
    properties.replace("<m:oMathParaPr>", '<m:oMathParaPr xmlns:m="urn:foreign">'),
    properties.replace("/>", "><m:r><m:t>lost</m:t></m:r></m:jc>"),
    properties.replace("/>", ">lost</m:jc>"),
    properties.replace("</m:oMathParaPr>", "<m:unknown/></m:oMathParaPr>"),
    properties.replace("</m:oMathParaPr>", '<m:jc m:val="center"/></m:oMathParaPr>'),
    properties + properties, `<m:oMath/>${properties}`
  ]) it(`rejects invalid paragraph properties without replacing output (${convert.name}, ${paragraph})`, async () => {
    const input = archive(paragraph), original = input.slice(), previous = Uint8Array.of(1, 2, 3);
    const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
    const result = await convert(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("Unsupported DOCX equation"), result.stderr);
    assert.deepEqual(files.get("/input.pdf"), previous);
    assert.deepEqual(files.get("/input.docx"), original);
  });

  it(`rejects damaged and missing documents (${convert.name})`, async () => {
    const input = new TextEncoder().encode("invalid Office package"), original = input.slice();
    const files = new Map([["/broken.docx", input]]);
    for (const name of ["broken", "missing"]) {
      const result = await convert(["--convert-to", "pdf", `/${name}.docx`], files);
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr);
      assert.equal(files.has(`/${name}.pdf`), false);
    }
    assert.deepEqual(files.get("/broken.docx"), original);
  });
}
