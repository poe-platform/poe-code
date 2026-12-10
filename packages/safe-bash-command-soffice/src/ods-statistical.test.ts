import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

// LibreOffice core sc/qa/unit/data/ods/new_cond_format_test.ods, MPL-2.0,
// revision 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573.
function rows(pdf: PdfDocument, page: number): string[][] {
  const lines = new Map<number, ReturnType<ReturnType<PdfDocument["getPage"]>["evaluateDisplayList"]>["glyphs"][number][]>();
  for (const glyph of pdf.getPage(page).evaluateDisplayList().glyphs) {
    const line = lines.get(glyph.baselineY) ?? []; line.push(glyph); lines.set(glyph.baselineY, line);
  }
  return [...lines].sort((a, b) => b[0] - a[0]).slice(1).map(([, glyphs]) => {
    const cells: string[] = []; let right = -Infinity;
    for (const glyph of glyphs.sort((a, b) => a.bbox[0] - b.bbox[0])) {
      if (glyph.bbox[0] - right > 20) cells.push("");
      cells[cells.length - 1] += glyph.unicode; right = glyph.bbox[2];
    }
    return cells;
  });
}

let reference: Uint8Array | undefined;
for (const control of ["original", "A", "B", "C", "disjoint"]) it(`prints statistical decimal formats (${control})`, async () => {
  const input = await readFile(new URL("./fixtures/new_cond_format_test.ods", import.meta.url));
  const entries = readZipArchiveEntries(input);
  if (control !== "original") {
    for (const part of ["content.xml", "styles.xml"]) {
      let xml = new TextDecoder().decode(entries.get(part)!);
      if (control === "A" || control === "B") xml = xml.replace('calcext:value="top-elements(5)"', 'calcext:value="&gt;=16"');
      if (control === "B" || control === "C") xml = xml.replace('style:name="ConditionalStyle_5f_15"', 'style:name="ConditionalStyle_15"');
      if (control === "disjoint") xml = xml.replace('calcext:target-range-address="Sheet1.B2:Sheet1.B22"', 'calcext:target-range-address="Sheet1.B2:Sheet1.B11 Sheet1.B12:Sheet1.B22"')
        .replace('calcext:base-cell-address="Sheet1.B2"', 'calcext:base-cell-address="Sheet1.B7"');
      entries.set(part, new TextEncoder().encode(xml));
    }
  }
  const files = new Map([["/input.ods", control === "original" ? input : createStoredZipArchive(Object.fromEntries(entries))]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.ods"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 3);
  // Every cell checked against native LibreOffice 26.8, including tied cutoffs
  // and the historical above-average( / above-equal-average( spellings.
  const values = [1, 2, 3, 4, 5, 6, 7, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 1, 2, 3];
  const equalValues = [2, 3, 4, 5, 6, 7, 11, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 2, 2, 3];
  const shown = (n: number, decimals: boolean) => decimals ? n.toFixed(2) : String(n);
  assert.deepEqual(rows(pdf, 0), values.map(n => [shown(n, n >= 16), shown(n, n <= 3), shown(n, n >= 19), shown(n, n <= 2)]));
  assert.deepEqual(rows(pdf, 1), values.map((n, i) => [shown(n, n >= 10), shown(n, n <= 7), shown(equalValues[i]!, equalValues[i]! >= 10)]));
  assert.deepEqual(rows(pdf, 2), equalValues.map(n => [shown(n, n <= 10)]));
  if (reference) assert.deepEqual(files.get("/input.pdf"), reference);
  reference = files.get("/input.pdf")!;
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/input.ods", files.get("/input.ods")!);
  const streamed = await runSofficeFileCli(["--convert-to", "pdf", "/input.ods"], {
    filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
  });
  assert.equal(streamed.exitCode, 0);
  assert.deepEqual(await readFuseFile(filesystem, "/input.pdf"), reference);

});

for (const route of ["bytes", "file"]) it(`rejects unsupported statistical rules without replacing the PDF (${route})`, async () => {
  const entries = readZipArchiveEntries(await readFile(new URL("./fixtures/new_cond_format_test.ods", import.meta.url)));
  entries.set("content.xml", new TextEncoder().encode(new TextDecoder().decode(entries.get("content.xml")!).replace("top-elements(5)", "top-percent(101)")));
  const input = createStoredZipArchive(Object.fromEntries(entries)), saved = new TextEncoder().encode("existing PDF");
  const files = new Map([["/input.ods", input], ["/input.pdf", saved]]), filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/input.ods", input); await writeFuseFile(filesystem, "/input.pdf", saved);
  let stderr = "";
  const result = route === "bytes" ? await runSofficeCli(["--convert-to", "pdf", "/input.ods"], files)
    : await runSofficeFileCli(["--convert-to", "pdf", "/input.ods"], { filesystem:filesystem,
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  assert.equal(result.exitCode, 1);
  assert.match("stderr" in result ? result.stderr : stderr, /conditional formatting/);
  assert.deepEqual(route === "bytes" ? files.get("/input.pdf") : await readFuseFile(filesystem, "/input.pdf"), saved);
});

it("exports statistical rules with a shared disjoint population and an unrelated base", async () => {
  const xml = `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:calcext="urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0">
  <office:automatic-styles><number:number-style style:name="N"><number:number number:decimal-places="2"/></number:number-style>
  <style:style style:name="encoded" style:display-name="Decimal" style:family="table-cell"><style:text-properties fo:font-weight="bold"/></style:style></office:automatic-styles>
  <office:body><office:spreadsheet><table:table table:name="Quoted Sheet">
  <table:table-row><table:table-cell office:value-type="float" office:value="1"/><table:table-cell/><table:table-cell office:value-type="float" office:value="9"/></table:table-row>
  <table:table-row><table:table-cell office:value-type="float" office:value="8"/><table:table-cell/><table:table-cell office:value-type="float" office:value="8"/></table:table-row>
  <calcext:conditional-formats><calcext:conditional-format calcext:target-range-address="'Quoted Sheet'.A1:'Quoted Sheet'.A2 'Quoted Sheet'.C1:'Quoted Sheet'.C2">
  <calcext:condition calcext:value="top-elements(2)" calcext:base-cell-address="'Quoted Sheet'.B7" calcext:apply-style-name="Decimal"/>
  </calcext:conditional-format></calcext:conditional-formats></table:table></office:spreadsheet></office:body></office:document-content>`;
  const files = new Map([["/input.ods", createStoredZipArchive({ "content.xml": new TextEncoder().encode(xml) })]]);
  for (const target of ["pdf", "xlsx"]) {
    const result = await runSofficeCli(["--convert-to", target, "/input.ods"], files);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  const direct = PdfDocument.load(files.get("/input.pdf")!).extractText();
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.xlsx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const exported = PdfDocument.load(files.get("/input.pdf")!).extractText();
  assert.equal(exported, direct);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(glyphs.filter(glyph => glyph.fontName?.includes("Bold")).map(glyph => glyph.unicode), ["9", "8", "8"]);
  assert.equal(glyphs.find(glyph => glyph.unicode === "1")?.fontName?.includes("Bold"), false);
});
