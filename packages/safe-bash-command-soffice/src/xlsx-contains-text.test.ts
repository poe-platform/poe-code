import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

// LibreOffice core sc/qa/unit/data/xlsx/conditional_fmt_checkpriority.xlsx
// at 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0).
it("merges original XLSX containsText and x14 rules by priority with byte/file parity", async () => {
  const input = await readFile(new URL("./fixtures/conditional_fmt_checkpriority.xlsx", import.meta.url));
  let reference: Uint8Array | undefined;
  for (const route of ["bytes", "file"]) {
    const files = new Map<string, Uint8Array>([["/input.xlsx", input]]), filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/input.xlsx", input);
    for (const target of ["pdf", "csv"]) {
      const args = ["--headless", "--convert-to", target, "/input.xlsx"];
      const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
        filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : undefined);
      const output = route === "bytes" ? files.get(`/input.${target}`)! : await readFuseFile(filesystem, `/input.${target}`);
      if (target === "csv") {
        assert.equal(new TextDecoder().decode(output), "ABC\n\nBAC\n");
        continue;
      }
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, 2);
      const fills = pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor);
      assert.deepEqual(fills.map(path => {
        const color = path.fillColor!;
        return [color.r, color.g, color.b].map(channel => Math.round(channel * 255));
      }), [[0, 176, 80], [255, 0, 0]], "A1 takes x14 green; A3 takes higher-priority containsText red");
      assert.equal(pdf.getPage(1).evaluateDisplayList().paths.length, 0);
      for (const page of pdf.extractPages()) assert.deepEqual(page.blocks.flatMap(block => block.lines.map(line => line.text.trim())), ["ABC", "BAC"]);
      if (reference) assert.deepEqual(output, reference);
      reference = output;
    }
    assert.ok(input.equals(route === "bytes" ? files.get("/input.xlsx")! : await readFuseFile(filesystem, "/input.xlsx")));
  }
});

for (const stop of [false, true]) it(`relocates case-insensitive containsText formulas and merges each style property (stopIfTrue=${stop})`, async () => {
  const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    ...xlsxMetadata("Sheet1"),
    "xl/styles.xml": `<styleSheet xmlns="${ns}"><cellXfs><xf numFmtId="0"/></cellXfs><dxfs>
      <dxf><fill><patternFill patternType="solid"><fgColor rgb="FFFF0000"/></patternFill></fill></dxf>
      <dxf><numFmt numFmtId="2" formatCode="0.00"/><fill><patternFill patternType="solid"><fgColor rgb="FF00FF00"/></patternFill></fill></dxf>
      </dxfs></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}"><sheetData>${["prefix BaC suffix", "no match", "bac", "bac"].map((text, index) => {
      const row = index + 1;
      return `<row r="${row}"><c r="A${row}"><v>${row}</v></c><c r="B${row}" t="inlineStr"><is><t>${text}</t></is></c></row>`;
    }).join("")}</sheetData>
      <conditionalFormatting sqref="A1:A4"><cfRule type="cellIs" operator="greaterThan" priority="2" dxfId="1"><formula>0</formula></cfRule></conditionalFormatting>
      <conditionalFormatting sqref="A1:A3"><cfRule type="containsText" operator="containsText" text="bac" priority="1" dxfId="0" stopIfTrue="${stop}"><formula>NOT(ISERROR(SEARCH("bac",$B1)))</formula></cfRule></conditionalFormatting>
      </worksheet>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
  let reference: Uint8Array | undefined;
  for (const route of ["bytes", "file"]) {
    const files = new Map([["/input.xlsx", input]]), filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/input.xlsx", input);
    for (const target of ["pdf", "csv"]) {
      const args = ["--convert-to", target, "/input.xlsx"];
      const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
        filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : undefined);
      const output = route === "bytes" ? files.get(`/input.${target}`)! : await readFuseFile(filesystem, `/input.${target}`);
      if (target === "csv") {
        assert.equal(new TextDecoder().decode(output), "1,prefix BaC suffix\n2,no match\n3,bac\n4,bac\n");
        continue;
      }
      const display = PdfDocument.load(output).getPage(0).evaluateDisplayList();
      const fills = display.paths.filter(path => path.fillColor);
      assert.deepEqual(fills.map(path => [path.fillColor!.r, path.fillColor!.g, path.fillColor!.b]),
        [[1, 0, 0], [0, 1, 0], [1, 0, 0], [0, 1, 0]], "only A1 and A3 match; A2 does not, A4 is outside the text-rule range");
      const rows = new Map<number, typeof display.glyphs[number][]>();
      for (const glyph of display.glyphs) {
        const row = Math.round(glyph.baselineY);
        rows.set(row, [...rows.get(row) ?? [], glyph]);
      }
      const text = [...rows.values()].map(row => row.sort((a, b) => a.bbox[0] - b.bbox[0]).map(glyph => glyph.unicode).join(""));
      assert.deepEqual(text, [stop ? "1prefix BaC suffix" : "1.00prefix BaC suffix", "2.00no match", stop ? "3bac" : "3.00bac", "4.00bac"]);
      if (reference) assert.deepEqual(output, reference);
      reference = output;
    }
  }
});
