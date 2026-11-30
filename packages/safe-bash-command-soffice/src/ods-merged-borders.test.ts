import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCli } from "./index.js";

for (const thickness of ["0.06pt", "2pt"]) for (const spanning of [false, true]) it(`prints ODS merged perimeters with ${thickness} borders (spanning pages: ${spanning})`, async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  const bytes = createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.spreadsheet"),
    "styles.xml": encode(`<office:document-styles ${ns}><office:automatic-styles><style:page-layout style:name="page"><style:page-layout-properties fo:page-width="200pt" fo:page-height="140pt" fo:margin="20pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="page"/></office:master-styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>
      <style:style style:name="sheet" style:family="table" style:master-page-name="Default"/>
      <style:style style:name="col" style:family="table-column"><style:table-column-properties style:column-width="60pt"/></style:style>
      <style:style style:name="row" style:family="table-row"><style:table-row-properties style:row-height="60pt"/></style:style>
      <style:style style:name="box" style:family="table-cell"><style:table-cell-properties fo:border="${thickness} solid #000000" fo:background-color="#cccccc"/><style:paragraph-properties fo:text-align="center"/></style:style>
    </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Dates" table:style-name="sheet"><table:table-column table:style-name="col" table:number-columns-repeated="2"/>
    ${[true, false].map((styled, index) => spanning && index === 1 ? '<table:table-row table:style-name="row"><table:covered-table-cell table:number-columns-repeated="2"/></table:table-row>' : `<table:table-row table:style-name="row"><table:table-cell table:style-name="box" table:number-columns-spanned="2"${spanning ? ' table:number-rows-spanned="2"' : ''} office:value-type="string"><text:p>2026-11-30</text:p></table:table-cell><table:covered-table-cell${styled ? ' table:style-name="box"' : ''}/></table:table-row>`).join("")}
    </table:table></office:spreadsheet></office:body></office:document-content>`)
  });
  const files = new Map([["/dates.ods", bytes]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/dates.ods"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/dates.pdf")!);
  assert.equal(pdf.pageCount, 2);
  for (let index = 0; index < pdf.pageCount; index++) {
    const display = pdf.getPage(index).evaluateDisplayList();
    const lines = display.paths.filter(path => path.strokeColor).flatMap(path => {
      const [a, b] = path.segments.slice(-2);
      return a?.kind === "move" && b?.kind === "line" ? [{ x1: a.x, y1: a.y, x2: b.x, y2: b.y }] : [];
    });
    const horizontal = lines.filter(line => line.y1 === line.y2);
    assert.equal(horizontal.length, spanning ? 2 : 4, "both physical columns carry the perimeter without an internal page seam");
    assert.ok(horizontal.every(line => Math.abs(line.x2 - line.x1) >= 59));
    assert.equal(lines.filter(line => line.x1 === line.x2).length, 2, "both outside vertical edges survive");
    assert.ok(lines.some(line => line.x1 === line.x2 && line.x1 > 130), "outer right edge is painted");
    assert.ok(display.paths.some(path => path.fillColor?.r === 0.8), "gray fill survives");
    if (!spanning) {
      const date = pdf.extractPages()[index]!.blocks.flatMap(block => block.lines).find(line => line.text.includes("2026-11-30"));
      assert.ok(date);
      assert.ok(Math.abs((date.bbox[0] + date.bbox[2]) / 2 - 82) < 3, "date stays centered across the merge");
    }
  }
  const csv = await runSofficeCli(["--convert-to", "csv", "/dates.ods"], files);
  assert.equal(csv.exitCode, 0, csv.stderr);
  assert.equal(new TextDecoder().decode(files.get("/dates.csv")), spanning ? '2026-11-30\n' : '2026-11-30\n2026-11-30\n');
});
