import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { parseSimpleSeparatedRows } from "@poe-code/spreadsheet-format-csv/sync-table";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

for (const route of ["bytes", "file"]) it(`refreshes Calc numeric, string and clock caches (${route})`, async t => {
  t.mock.method(Date, "now", () => Date.UTC(2000, 0, 1));
  const source = createStoredZipArchive({ "content.xml": new TextEncoder().encode(`<office:document-content
    xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
    xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet><table:table table:name="Data">
    <table:table-row><table:table-cell table:formula="of:=DAY(2)" office:value-type="float" office:value="1"/></table:table-row>
    <table:table-row><table:table-cell table:formula="of:=ORG.OPENOFFICE.DAYSINMONTH(1)" office:value-type="string" office:string-value="cached text"><text:p>cached text</text:p></table:table-cell></table:table-row>
    <table:table-row><table:table-cell table:formula="of:=[.A1]+41"/></table:table-row>
    <table:table-row><table:table-cell table:formula="of:=NOW()" office:value-type="float" office:value="12345"/></table:table-row>
    <table:table-row><table:table-cell table:formula="of:=2+3" office:value-type="float" office:value="2"/></table:table-row>
    <table:table-row><table:table-cell table:formula="of:=DAY([.A5])" office:value-type="float" office:value="4"/></table:table-row>
    <table:table-row><table:table-cell table:formula="of:=[.A6]+[.A5]" office:value-type="float" office:value="6"/></table:table-row>
    </table:table></office:spreadsheet></office:body></office:document-content>`) });
  const files = new Map([["/cache.ods", source]]);
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/cache.ods", source);
  const args = ["--convert-to", "pdf", "/cache.ods"];
  const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
    filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
  });
  assert.equal(result.exitCode, 0);
  const lines = PdfDocument.load(route === "bytes" ? files.get("/cache.pdf")! : await readFuseFile(filesystem, "/cache.pdf")).extractPages().flatMap(page => page.blocks.flatMap(block => block.lines.map(line => line.text)));
  for (const expected of ["1", "31", "42", "36526", "5", "4", "9"]) assert.ok(lines.includes(expected), JSON.stringify(lines));
});

for (const route of ["bytes", "file"]) it(`preserves LibreOffice's date function fixture results in PDF and all 31 CSV rows (${route})`, async () => {
  // LibreOffice core sc/qa/unit/data/ods/date-time-functions.ods at
  // 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0).
  const source = await readFile(new URL("./fixtures/date-time-functions.ods", import.meta.url));
  const files = new Map([["/dates.ods", source as Uint8Array]]);
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/dates.ods", source);
  for (const target of ["csv", "pdf"]) {
    const args = ["--convert-to", target, "/dates.ods"];
    const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
      filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0);
    if (route === "file") files.set(`/dates.${target}`, await readFuseFile(filesystem, `/dates.${target}`));
  }
  const csv = new TextDecoder().decode(files.get("/dates.csv"));
  const expected = await readFile(new URL("./fixtures/date-time-functions.csv", import.meta.url), "utf8");
  assert.deepEqual(parseSimpleSeparatedRows(csv, ","), parseSimpleSeparatedRows(expected, ","));
  assert.equal(csv.trimEnd().split("\n").length, 31);
  const pdf = PdfDocument.load(files.get("/dates.pdf")!);
  assert.equal(pdf.pageCount, 2);
  assert.ok(!pdf.extractText().includes("#NAME?"));
  assert.ok(!pdf.extractText().includes("#N/A"));
  // Compare each reported row's painted glyphs, including repeated values that
  // text extraction may combine across adjacent rows or columns.
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const rows = [4, 7, 8, 9, 13, 16, 24, 26, 27, 29, 31];
  const values = ["3031121", "302829", "366365", "41749", "10", "23", "152", "1011", "5252", "189919001991", "12"];
  // Optimal rows can expand to the current font metrics; identify painted rows
  // by their actual baselines instead of assuming the saved 12.81pt heights.
  const paintedRows: string[] = [];
  let baseline = Infinity;
  let line: typeof glyphs[number][] = [];
  for (const glyph of [...glyphs].sort((a, b) => b.baselineY - a.baselineY)) {
    if (baseline - glyph.baselineY > 1) {
      if (line.length) paintedRows.push(line.sort((a, b) => a.bbox[0] - b.bbox[0]).map(g => g.unicode).join(""));
      line = [];
      baseline = glyph.baselineY;
    }
    line.push(glyph);
  }
  if (line.length) paintedRows.push(line.sort((a, b) => a.bbox[0] - b.bbox[0]).map(g => g.unicode).join(""));
  let previous = -1;
  for (const [index, row] of rows.entries()) {
    const found = paintedRows.indexOf(values[index]!, previous + 1);
    assert.ok(found > previous, `row ${row}: ${values[index]}`);
    previous = found;
  }
});

// LibreOffice core sc/qa/unit/data/ods/shared-formula/column-labels.ods at
// 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0).
for (const route of ["bytes", "file"]) for (const variant of ["original", "edited", "uncached"]) {
  it(`refreshes Calc column-label arithmetic in PDF and CSV (${route}, ${variant})`, async () => {
    const parts = readZipArchiveEntries(await readFile(new URL("./fixtures/column-labels.ods", import.meta.url)));
    let xml = new TextDecoder().decode(parts.get("content.xml"));
    if (variant !== "original") xml = xml.replace(
      'office:value="0" calcext:value-type="float"><text:p>0</text:p>',
      'office:value="2" calcext:value-type="float"><text:p>2</text:p>');
    if (variant === "uncached") xml = xml.split("<table:table-cell ").map(cell => {
      if (!cell.startsWith("table:formula=")) return cell;
      const start = cell.indexOf(' office:value="'), end = cell.indexOf('"', start + 15);
      cell = cell.slice(0, start) + cell.slice(end + 1);
      const paragraph = cell.indexOf("<text:p>"), close = cell.indexOf("</text:p>", paragraph);
      return cell.slice(0, paragraph) + cell.slice(close + 9);
    }).join("<table:table-cell ");
    parts.set("content.xml", new TextEncoder().encode(xml));
    const source = createStoredZipArchive(Object.fromEntries(parts));
    const files = new Map([["/labels.ods", source]]), filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/labels.ods", source);
    const expected = variant === "original" ? ["0", "5", "5", "0", "0"] : ["2", "5", "7", "10", "0.4"];
    for (const target of ["csv", "pdf", "csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,false,false,false,-1"]) {
      const args = ["--headless", "--convert-to", target, "/labels.ods"];
      const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
        filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
      });
      assert.equal(result.exitCode, 0);
      const path = target.startsWith("csv:") ? "/labels-column.csv" : `/labels.${target}`;
      const output = route === "bytes" ? files.get(path)! : await readFuseFile(filesystem, path);
      const expectedRows = [expected, ["10", "5", "15", "50", "2"], ["24", "6", "30", "144", "4"], ["21", "7", "28", "147", "3"], ["40", "8", "48", "320", "5"]];
      if (target.startsWith("csv")) assert.deepEqual(parseSimpleSeparatedRows(new TextDecoder().decode(output), ",")!.slice(1, 6), expectedRows);
      else {
        const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
        const rows = new Map<number, typeof glyphs[number][]>();
        for (const glyph of glyphs) {
          const key = Math.round(glyph.baselineY);
          rows.set(key, [...rows.get(key) ?? [], glyph]);
        }
        const dataRows = [...rows.values()].sort((a, b) => b[0]!.baselineY - a[0]!.baselineY).slice(2, 7);
        assert.deepEqual(dataRows.map(row => row.sort((a, b) => a.bbox[0] - b.bbox[0]).map(glyph => glyph.unicode).join("")), expectedRows.map(row => row.join("")));
      }
    }
  });
}

for (const route of ["bytes", "file"]) for (const paragraph of ["", "<text:p/>"]) {
  it(`calculates uncached numeric formulas and preserves empty string caches (${route}, paragraph: ${!!paragraph})`, async () => {
    const source = createStoredZipArchive({ "content.xml": new TextEncoder().encode(`<office:document-content
      xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
      xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet><table:table table:name="Data"><table:table-row>
      <table:table-cell table:formula="of:=ROWS([.A1:.A3])" office:value-type="float">${paragraph}</table:table-cell>
      <table:table-cell table:formula="of:=IF(1;&quot;&quot;;&quot;wrong&quot;)" office:value-type="string"><text:p/></table:table-cell>
      <table:table-cell table:formula="of:=IF(1;&quot;&quot;;&quot;wrong&quot;)" office:value-type="string" office:string-value=""/>
      <table:table-cell office:value-type="string"><text:p>end</text:p></table:table-cell>
      </table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`) });
    const files = new Map([["/empty.ods", source]]), filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/empty.ods", source);
    for (const target of ["csv", "pdf"]) {
      const args = ["--convert-to", target, "/empty.ods"];
      const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
        filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
      });
      assert.equal(result.exitCode, 0);
      if ("stderr" in result) assert.equal(result.stderr, "");
      const output = route === "bytes" ? files.get(`/empty.${target}`)! : await readFuseFile(filesystem, `/empty.${target}`);
      if (target === "csv") assert.deepEqual(parseSimpleSeparatedRows(new TextDecoder().decode(output), ","), [["3", "", "", "end"]]);
      else assert.deepEqual(PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), "3end");
    }
  });
}

for (const route of ["bytes", "file"]) it(`preserves LibreOffice error caches without turning literal text into errors (${route})`, async () => {
  const rows = [["MISSINGFUNCTION()", "#NAME?"], ["1/0", "#DIV/0!"], ["#REF!", "#REF!"]]
    .map(([formula, error]) => `<table:table-row><table:table-cell table:formula="of:=${formula}" office:value-type="string" office:string-value="" calcext:value-type="error"><text:p>${error}</text:p></table:table-cell></table:table-row>`).join("");
  const source = createStoredZipArchive({ "content.xml": new TextEncoder().encode(`<office:document-content
    xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
    xmlns:calcext="urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0"
    xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet><table:table table:name="Data">
    ${rows}<table:table-row><table:table-cell table:formula="of:=IF(1;&quot;&quot;;&quot;wrong&quot;)" office:value-type="string" office:string-value=""><text:p/></table:table-cell></table:table-row>
    <table:table-row><table:table-cell office:value-type="string" office:string-value="#NAME?"><text:p>#NAME?</text:p></table:table-cell></table:table-row>
    </table:table></office:spreadsheet></office:body></office:document-content>`) });
  const files = new Map([["/errors.ods", source]]), filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/errors.ods", source);
  for (const target of ["csv", "pdf", "xlsx"]) {
    const args = ["--headless", "--convert-to", target, "/errors.ods"];
    const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
      filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0);
    const output = route === "bytes" ? files.get(`/errors.${target}`)! : await readFuseFile(filesystem, `/errors.${target}`);
    if (target === "csv") assert.deepEqual(parseSimpleSeparatedRows(new TextDecoder().decode(output), ","), [["#NAME?"], ["#DIV/0!"], ["#REF!"], [""], ["#NAME?"]]);
    else if (target === "pdf") assert.equal(PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), "#NAME?#DIV/0!#REF!#NAME?");
    else {
      const xml = new TextDecoder().decode(readZipArchiveEntries(output).get("xl/worksheets/sheet1.xml"));
      for (const [index, error] of ["#NAME?", "#DIV/0!", "#REF!"].entries()) {
        const cell = xml.split(`<c r="A${index + 1}"`)[1]!.split("</c>")[0]!;
        assert.ok(cell.includes('t="e"'), cell);
        assert.ok(cell.includes(`<v>${error}</v>`), cell);
      }
      assert.ok(!xml.split('<c r="A4"')[1]!.split("</c>")[0]!.includes('t="e"'));
      assert.ok(!xml.split('<c r="A5"')[1]!.split("</c>")[0]!.includes('t="e"'));
    }
  }
  assert.deepEqual(route === "bytes" ? files.get("/errors.ods") : await readFuseFile(filesystem, "/errors.ods"), source);
});
