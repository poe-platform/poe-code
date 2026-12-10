import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, PdfPage, type PdfDisplayList } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0),
// chart2/qa/extras/chart2dump/data/percent_stacked_area_chart.ods.
// SHA256: e27368a2906009a685e0c21d6914998e6bf20c97e83dfc99eb88e41d5a55f751.
const original = readFileSync(new URL("./fixtures/percent-stacked-area-chart.ods", import.meta.url));

for (const route of ["bytes", "filesystem"]) for (const quantity of [88, 176]) {
  it(`prints percentage-stacked revenue areas (${route}, first quantity ${quantity})`, async t => {
    const entries = readZipArchiveEntries(original);
    if (quantity !== 88) entries.set("content.xml", new TextEncoder().encode(new TextDecoder().decode(entries.get("content.xml")!)
      .replace('office:value="88"', `office:value="${quantity}"`)));
    const source = quantity === 88 ? original : createStoredZipArchive(Object.fromEntries(entries));
    const labels: string[] = [];
    let chart: PdfDisplayList | undefined;
    const evaluate = PdfPage.prototype.evaluateDisplayList, drawText = PdfPage.prototype.drawText;
    t.mock.method(PdfPage.prototype, "evaluateDisplayList", function (this: PdfPage, ...args: Parameters<typeof evaluate>) {
      const list = evaluate.apply(this, args);
      if (this.width > 620 && this.width < 624) chart = list;
      return list;
    });
    t.mock.method(PdfPage.prototype, "drawText", function (this: PdfPage, ...args: Parameters<typeof drawText>) {
      if (this.width > 620 && this.width < 624) labels.push(args[0]);
      return drawText.apply(this, args);
    });
    const files = new Map([["/input.ods", source]]), filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/input.ods", source);
    let stderr = "";
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.ods"];
    const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
      filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "bytes" ? files.get("/out/input.pdf")! : await readFuseFile(filesystem, "/out/input.pdf"));
    assert.equal(pdf.pageCount, 2);
    for (let i = 0; i < 2; i++) {
      assert.equal(pdf.getPage(i).evaluateDisplayList().images.length, 1, "chart continues across both pages");
    }
    for (const label of ["Annaul Revenue", "Quarter", "Income (Ft)", "0%", "100%", "1. quarter", "2. quarter", "3. quarter", "4. quarter"])
      assert.ok(labels.includes(label), `chart retains ${label}`);
    assert.deepEqual(labels.filter(label => ["Inkjet", "Leser", "Multifunction", "Picture"].includes(label)),
      ["Picture", "Multifunction", "Leser", "Inkjet"], "legend follows the top-to-bottom band order");
    assert.ok(chart);
    const bands = new Map<string, { x: number; y: number }[]>();
    for (const operation of chart.operations ?? []) for (const clip of operation.value.clipPaths ?? []) {
      const segments = "segments" in clip ? clip.segments : clip;
      if (segments.length !== 9) continue;
      const points = segments.filter(segment => segment.kind === "move" || segment.kind === "line");
      bands.set(JSON.stringify(points), points);
    }
    assert.equal(bands.size, 4, "all four filled bands reach the rendered chart");
    const revenue = [[quantity * 49990, 8098380, 4799040, 6448710], [3149650, 4499500, 5399400, 7919120],
      [1599800, 4399450, 3199600, 7999000], [2504850, 5009700, 7514550, 10019400]];
    const cm = 72 / 2.54, bottom = (8.784 - 1.345 - 6.003) * cm, height = 6.003 * cm;
    for (const [series, points] of [...bands.values()].entries()) for (let quarter = 0; quarter < 4; quarter++) {
      const total = revenue.reduce((sum, row) => sum + row[quarter]!, 0);
      const lower = revenue.slice(0, series).reduce((sum, row) => sum + row[quarter]!, 0) / total;
      const upper = revenue.slice(0, series + 1).reduce((sum, row) => sum + row[quarter]!, 0) / total;
      assert.ok(Math.abs(points[quarter]!.x - (3.619 + quarter / 3 * 15.104) * cm) < 0.01);
      assert.ok(Math.abs((points[quarter]!.y - bottom) / height - upper) < 0.00001, `series ${series}, quarter ${quarter} upper boundary`);
      assert.ok(Math.abs((points[7 - quarter]!.y - bottom) / height - lower) < 0.00001, "adjacent bands meet without overlap");
      if (series === 3) assert.equal(upper, 1, "top boundary is 100% at every quarter");
    }
    const printed = pdf.extractText().split(/\s/u).join("").split(",").join("");
    for (const amount of [String(quantity * 49990), "3149650", "1599800", "2504850", String(1073 + quantity - 88)])
      assert.ok(printed.includes(amount), `table retains ${amount}`);
    const picture = pdf.getPage(0).evaluateDisplayList().images[0]!;
    const chartTop = picture.matrix[5] + picture.matrix[3];
    const tableBottom = Math.min(...pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.matrix[5]));
    assert.ok(chartTop < tableBottom, "cell-anchored chart stays below the tables");
    const offset = (Math.round((1.345 + 6.003 * 0.9) * cm * 2) * picture.width + Math.round(4 * cm * 2)) * 4;
    assert.deepEqual([...picture.decodedRgba!.slice(offset, offset + 3)], [255, 0, 0], "bottom band is filled red in the final PDF");
  });
}
