import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, PdfPage } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// Apache POI (Apache-2.0), revision 52401ba0d834014c098a60873f24022ee401df3f,
// test-data/spreadsheet/chartTitle_withTitleFormula.xlsx
// SHA256: 120375c8bfd5b5e7cbb388531a1f328adde31f628419cfdc29202981e3a7bd93.
const original = readFileSync(new URL("./fixtures/chartTitle_withTitleFormula.xlsx", import.meta.url));
for (const variant of ["original", "changed", "uncached", "stale", "smooth", "mixed", "missing-reference", "gap", "span", "zero"]) it(`exports XLSX line charts atomically (${variant})`, async t => {
  const entries = readZipArchiveEntries(original), encode = new TextEncoder(), decode = new TextDecoder();
  let chart = decode.decode(entries.get("xl/charts/chart1.xml")!);
  chart = chart.replaceAll("scatterChart", "lineChart").replace('<c:scatterStyle val="lineMarker"/>', '<c:grouping val="standard"/>').replaceAll("xVal", "cat").replaceAll("yVal", "val");
  const changed = variant === "changed" || variant === "uncached" || variant === "stale";
  const title = changed ? "Changed workbook title" : "Formula Title from Excel 2016";
  const blank = ["gap", "span", "zero"].includes(variant);
  if (blank) {
    entries.set("xl/worksheets/sheet1.xml", encode.encode(decode.decode(entries.get("xl/worksheets/sheet1.xml")!).replace('<c r="B2"><v>1.9</v></c>', '')));
    chart = chart.replace('<c:dispBlanksAs val="gap"/>', `<c:dispBlanksAs val="${variant}"/>`);
  }
  if (changed) {
    entries.set("xl/worksheets/sheet1.xml", encode.encode(decode.decode(entries.get("xl/worksheets/sheet1.xml")!).replace('<c r="B3"><v>3.4</v>', '<c r="B3"><v>4.9</v>')));
    entries.set("xl/sharedStrings.xml", encode.encode(decode.decode(entries.get("xl/sharedStrings.xml")!).replace("Formula Title from Excel 2016", title)));
    if (variant !== "stale") chart = chart.replace("Formula Title from Excel 2016", title).replace('<c:v>3.4</c:v>', '<c:v>4.9</c:v>');
  }
  if (variant === "uncached") for (const tag of ["numCache", "strCache"]) while (chart.includes(`<c:${tag}>`)) {
    const start = chart.indexOf(`<c:${tag}>`), end = chart.indexOf(`</c:${tag}>`, start) + tag.length + 5;
    chart = chart.slice(0, start) + chart.slice(end);
  }
  if (variant === "missing-reference") chart = chart.replace("<c:f>Sheet1!$B$1:$B$4</c:f>", "");
  if (variant === "smooth") chart = chart.replace('<c:smooth val="0"/>', '<c:smooth val="1"/>');
  if (variant === "mixed") chart = chart.replace('</c:lineChart>', '</c:lineChart><c:scatterChart/>');
  entries.set("xl/charts/chart1.xml", encode.encode(chart));
  const source = createStoredZipArchive(Object.fromEntries(entries));
  const paths: Parameters<PdfPage["drawPath"]>[] = [], labels: string[] = [];
  const drawPath = PdfPage.prototype.drawPath, drawText = PdfPage.prototype.drawText;
  t.mock.method(PdfPage.prototype, "drawPath", function (this: PdfPage, ...args: Parameters<typeof drawPath>) { paths.push(args); return drawPath.apply(this, args); });
  t.mock.method(PdfPage.prototype, "drawText", function (this: PdfPage, ...args: Parameters<typeof drawText>) { labels.push(args[0]); return drawText.apply(this, args); });
  let reference: Uint8Array | undefined;
  for (const route of ["async", "command"]) {
    paths.length = 0; labels.length = 0;
    const previous = encode.encode("UNCHANGED"), files = new Map([["/input.xlsx", source], ["/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xlsx", source); await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", "/input.xlsx"];
    let stderr = "";
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decode.decode(bytes); } }
    });
    const output = route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (variant === "smooth" || variant === "mixed" || variant === "missing-reference") {
      assert.equal(result.exitCode, 1); assert.deepEqual(output, previous); continue;
    }
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.equal(PdfDocument.load(output).pageCount, 1);
    if (reference) assert.deepEqual(output, reference); reference = output;
    assert.ok(labels.includes(title));
    assert.ok(!labels.some(label => label.includes("Sheet1!")));
    const connection = paths.find(([segments, options]) => segments.length === (blank && variant !== "zero" ? 3 : 4) && options?.stroke?.b === 213 / 255)!;
    assert.ok(connection, "theme accent1 (#5B9BD5) connected four-point series");
    const points = connection[0].map(point => {
      assert.ok(point.kind === "move" || point.kind === "line");
      return point;
    });
    if (blank && variant !== "zero") {
      assert.equal(points[1]!.kind, variant === "gap" ? "move" : "line");
      assert.ok(Math.abs((points[1]!.x - points[0]!.x) / (points[2]!.x - points[0]!.x) - 2 / 3) < 1e-10);
      assert.equal(paths.filter(([, options]) => options?.fill?.b === 213 / 255).length, 3);
      continue;
    }
    assert.ok(Math.abs((points[1]!.x - points[0]!.x) / (points[3]!.x - points[0]!.x) - 1 / 3) < 1e-10);
    assert.ok(Math.abs((points[2]!.y - points[1]!.y) / (points[0]!.y - points[1]!.y) - (variant === "zero" ? 3.4 / 7.2 : (changed ? 3 : 1.5) / 5.3)) < 1e-10);
    assert.equal(paths.filter(([, options]) => options?.fill?.b === 213 / 255).length, 4, "four circle markers");
  }
});

for (const changed of [false, true]) it(`preserves two line series, blank positions, markers and labels (changed values: ${changed})`, async t => {
  const entries = readZipArchiveEntries(original), encode = new TextEncoder();
  const cycles = [4, 4, 4, 4, 5, 5, 5, 5], rates = [46.4, 46.5, 47.8, 48.3, 55.7, 56.9, 57.8, 58.1];
  if (changed) rates[3] = 52;
  entries.set("xl/worksheets/sheet1.xml", encode.encode(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetFormatPr defaultRowHeight="15"/><sheetData><row r="1"><c r="E1" t="inlineStr"><is><t>Nombre de cycles</t></is></c><c r="F1" t="inlineStr"><is><t>taux</t></is></c></row>${cycles.map((value, index) => `<row r="${index + 3}"><c r="A${index + 3}" t="inlineStr"><is><t>Cycle ${index + 1}</t></is></c><c r="C${index + 3}"><v>${value}</v></c><c r="D${index + 3}"><v>${rates[index]}</v></c></row>`).join("")}</sheetData><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/><drawing r:id="rId1"/></worksheet>`));
  const decode = new TextDecoder();
  entries.set("xl/workbook.xml", encode.encode(decode.decode(entries.get("xl/workbook.xml")!).replace("</sheets>", '<sheet name="Graph2" sheetId="2" r:id="graph"/></sheets>')));
  entries.set("xl/_rels/workbook.xml.rels", encode.encode(decode.decode(entries.get("xl/_rels/workbook.xml.rels")!).replace("</Relationships>", '<Relationship Id="graph" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>')));
  entries.set("[Content_Types].xml", encode.encode(decode.decode(entries.get("[Content_Types].xml")!).replace("</Types>", '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>')));
  entries.set("xl/worksheets/sheet1.xml", encode.encode(decode.decode(entries.get("xl/worksheets/sheet1.xml")!).replace('<drawing r:id="rId1"/>', "")));
  entries.set("xl/worksheets/sheet2.xml", encode.encode('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetFormatPr defaultRowHeight="15"/><sheetData/><pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/><drawing r:id="rId1"/></worksheet>'));
  entries.set("xl/worksheets/_rels/sheet2.xml.rels", entries.get("xl/worksheets/_rels/sheet1.xml.rels")!);
  entries.delete("xl/worksheets/_rels/sheet1.xml.rels");
  const series = (order: number, column: string, label: string, color: string, marker: string) => `<c:ser><c:idx val="${order}"/><c:order val="${order}"/><c:tx><c:strRef><c:f>Sheet1!$${label}$1</c:f><c:strCache><c:pt idx="0"><c:v>STALE</c:v></c:pt></c:strCache></c:strRef></c:tx><c:spPr><a:ln><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:ln></c:spPr><c:marker><c:symbol val="${marker}"/><c:size val="6"/></c:marker><c:cat><c:strRef><c:f>Sheet1!$A$2:$A$10</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>Sheet1!$${column}$2:$${column}$10</c:f><c:numCache><c:pt idx="0"><c:v>9999</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser>`;
  entries.set("xl/charts/chart1.xml", encode.encode(`<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>TEST</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:lineChart><c:grouping val="standard"/>${series(1, "D", "F", "FF00FF", "square")}${series(0, "C", "E", "0000FF", "diamond")}</c:lineChart><c:catAx><c:title><c:tx><c:rich><a:p><a:r><a:t>Sample</a:t></a:r></a:p></c:rich></c:tx></c:title></c:catAx><c:valAx><c:title><c:tx><c:rich><a:p><a:r><a:t>Value</a:t></a:r></a:p></c:rich></c:tx></c:title></c:valAx><c:spPr><a:solidFill><a:srgbClr val="C0C0C0"/></a:solidFill></c:spPr></c:plotArea><c:legend/><c:dispBlanksAs val="gap"/></c:chart></c:chartSpace>`));
  const paths: Parameters<PdfPage["drawPath"]>[] = [], labels: string[] = [], rects: Parameters<PdfPage["drawRect"]>[] = [];
  const drawPath = PdfPage.prototype.drawPath, drawText = PdfPage.prototype.drawText, drawRect = PdfPage.prototype.drawRect;
  t.mock.method(PdfPage.prototype, "drawPath", function (this: PdfPage, ...args: Parameters<typeof drawPath>) { paths.push(args); return drawPath.apply(this, args); });
  t.mock.method(PdfPage.prototype, "drawText", function (this: PdfPage, ...args: Parameters<typeof drawText>) { labels.push(args[0]); return drawText.apply(this, args); });
  t.mock.method(PdfPage.prototype, "drawRect", function (this: PdfPage, ...args: Parameters<typeof drawRect>) { rects.push(args); return drawRect.apply(this, args); });
  const files = new Map([["/input.xlsx", createStoredZipArchive(Object.fromEntries(entries))]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.xlsx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 2);
  assert.equal(pdf.getPage(0).evaluateDisplayList().images.length, 0);
  assert.equal(pdf.getPage(1).evaluateDisplayList().images.length, 1);
  for (const label of ["TEST", "Nombre de cycles", "taux", "Sample", "Value", "Cycle 1", "Cycle 8"]) assert.ok(labels.includes(label), label);
  assert.ok(labels.indexOf("Nombre de cycles") < labels.indexOf("taux"), "legend follows c:order, not XML order");
  assert.ok(!labels.includes("STALE"));
  const lines = paths.filter(([segments, paint]) => segments.length === 8 && paint?.stroke?.b === 1);
  assert.equal(lines.length, 2);
  assert.equal(lines[0]![1]?.stroke?.r, 0, "blue cycle series first");
  const points = lines[1]![0].map(point => { assert.ok(point.kind === "line" || point.kind === "move"); return point; });
  assert.ok(Math.abs((points[3]!.y - points[0]!.y) / (points[7]!.y - points[0]!.y) - ((changed ? 52 : 48.3) - 46.4) / (58.1 - 46.4)) < 1e-10);
  assert.equal(paths.filter(([segments, paint]) => segments.length === 5 && paint?.fill?.b === 1 && paint.fill.r === 0).length, 9, "eight diamonds plus legend, no blank marker");
  assert.equal(rects.filter(([rect]) => rect.fill?.r === 1 && rect.fill.b === 1 && rect.fill.g === 0).length, 9, "eight squares plus legend");
  assert.ok(rects.some(([rect]) => rect.fill?.r === 192 / 255 && rect.fill.g === 192 / 255 && rect.fill.b === 192 / 255));
});
