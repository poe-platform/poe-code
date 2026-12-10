import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, PdfPage } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0),
// chart2/qa/extras/data/ods/axis-numformats-linked.ods, original SHA256:
// 0acdb38054b314e9d835ed117768ce2dfb842516ad46039ed1e73774dfe40088.
// Parsed Object 1/content.xml and set only ch9 graphic-properties draw:stroke="none";
// all other ZIP members are unchanged. Both original axis titles are retained.


for (const markersOnly of [true, false]) for (const route of ["bytes", "filesystem"]) for (const heading of [false, true]) {
  it(`keeps ODS axis titles beside their axes (${route}, main title: ${heading}, markers only: ${markersOnly})`, async t => {
    const source = readFileSync(new URL(`./fixtures/axis-numformats-linked${markersOnly ? "-markers" : ""}.ods`, import.meta.url));
    const entries = readZipArchiveEntries(source);
    if (heading) entries.set("Object 1/content.xml", new TextEncoder().encode(new TextDecoder().decode(entries.get("Object 1/content.xml")!)
      .replace("</chart:plot-area>", "</chart:plot-area><chart:title><text:p>Actual heading</text:p></chart:title>")));
    const input = createStoredZipArchive(Object.fromEntries(entries));
    const labels: Parameters<PdfPage["drawText"]>[] = [];
    let verticalGlyphs = "";
    const drawText = PdfPage.prototype.drawText;
    t.mock.method(PdfPage.prototype, "drawText", function (this: PdfPage, ...args: Parameters<typeof drawText>) {
      if (this.width < 500) labels.push(args);
      drawText.apply(this, args);
      if (args[0] === "Not Linked") verticalGlyphs = this.evaluateDisplayList().glyphs
        .filter(glyph => glyph.matrix[4] < 30 && glyph.unicode.trim()).map(glyph => glyph.unicode).join("");
    });
    const files = new Map([["/input.ods", input]]), filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/input.ods", input);
    let stderr = "";
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.ods"];
    const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
      filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "bytes" ? files.get("/out/input.pdf")! : await readFuseFile(filesystem, "/out/input.pdf"));
    assert.equal(pdf.pageCount, 2, "chart still spans two pages");
    for (let i = 0; i < 2; i++) assert.equal(pdf.getPage(i).evaluateDisplayList().images.length, 1);
    assert.equal(labels.filter(([label]) => label === "Linked To Source").length, 1);
    assert.equal(labels.filter(([label]) => label === "Not Linked").length, 1, "Y axis title must not be omitted");
    assert.deepEqual(labels.filter(([, options]) => options.size === 14).map(([label]) => label), heading ? ["Actual heading"] : [], "only a direct chart title is a heading");
    const horizontal = labels.find(([label]) => label === "Linked To Source")![1];
    const vertical = labels.find(([label]) => label === "Not Linked")![1];
    assert.equal(horizontal.size, 9);
    assert.equal(vertical.size, 9);
    assert.equal(horizontal.rotateRadians ?? 0, 0);
    assert.equal(vertical.rotateRadians, Math.PI / 2);
    assert.ok(Math.abs(horizontal.x - 5.697 * 72 / 2.54) < 1, "X title retains its saved horizontal position");
    assert.ok(horizontal.y < (9 - 7.192) * 72 / 2.54 - 15, "X title stays below the plot and tick labels");
    assert.ok(vertical.x < 1.331 * 72 / 2.54, "Y title stays to the left of the ticks");
    assert.ok(Math.abs(vertical.y - (9 - 5.185) * 72 / 2.54) < 1, "rotated Y title retains its saved anchor");
    assert.equal(verticalGlyphs, "NotLinked", "vertical title reaches the rendered chart");
    assert.ok(labels.some(([label]) => label === "200%"), "X percentage ticks remain formatted");
    assert.ok(labels.some(([label]) => label.trim() === "2.00"), "Y ticks keep two decimal places");
    for (const value of ["100%", "200%", "300%", "$2.00", "$3.00", "$4.00"])
      assert.ok(pdf.extractText().includes(value), `workbook value ${value} remains printed`);
    assert.ok(pdf.extractText().includes("Sheet1"), "sheet header remains printed");
    for (let i = 0; i < 2; i++) assert.ok(pdf.getPage(i).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("").includes("Page"), "page footers remain printed");
  });
}
