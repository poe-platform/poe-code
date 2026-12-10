import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

// Geometry/styles from Apache POI's 50755_workday_formula_example.xlsx:
// https://raw.githubusercontent.com/apache/poi/52401ba0d834014c098a60873f24022ee401df3f/test-data/spreadsheet/50755_workday_formula_example.xlsx
// SHA256 c519f7c90b74d2c92500c47370a6b85a0a19430a0ee6470254fcbeaaa71fc505
for (const family of ["Calibri", "Arial"]) for (const narrow of [false, true]) {
  it(`prints fitting workday dates and hashes narrow numbers (${family}, narrow=${narrow})`, async () => {
    const parts = {
      ...xlsxMetadata("Workdays"),
      "xl/styles.xml": `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="${family}"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellXfs count="2"><xf fontId="0" fillId="0" borderId="0" numFmtId="0"/><xf fontId="0" fillId="0" borderId="0" numFmtId="15" applyAlignment="1"><alignment horizontal="left"/></xf></cellXfs></styleSheet>`,
      "xl/worksheets/sheet1.xml": `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${narrow ? '<col min="1" max="2" width="4" customWidth="1"/>' : '<col min="2" max="2" width="9.7109375" bestFit="1" customWidth="1"/>'}</cols><sheetData><row r="2"><c r="A2" s="1"><v>40575</v></c><c r="B2" s="1"><f>WORKDAY(A2,5)</f><v>40582</v></c></row><row r="3"><c r="A3" s="1"><v>40576</v></c><c r="B3" s="1"><f t="shared" ref="B3:B4" si="0">WORKDAY(A3,5)</f><v>40583</v></c></row><row r="4"><c r="A4" s="1"><v>40577</v></c><c r="B4" s="1"><f t="shared" si="0"/><v>40584</v></c></row></sheetData></worksheet>`
    };
    const input = createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
    let reference: string | undefined;
    for (const route of ["bytes", "file"]) {
      const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.xlsx"];
      let output: Uint8Array;
      if (route === "file") {
        const filesystem = createMemoryFuseFileSystem();
        await writeFuseFile(filesystem, "/input.xlsx", input);
        let stderr = "";
        const result = await runSofficeFileCli(args, { filesystem:filesystem, stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
        assert.equal(result.exitCode, 0, stderr);
        output = await readFuseFile(filesystem, "/out/input.pdf");
      } else {
        const files = new Map([["/input.xlsx", input]]);
        const result = await runSofficeCli(args, files);
        assert.equal(result.exitCode, 0, result.stderr);
        output = files.get("/out/input.pdf")!;
      }
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, 1);
      // Check painted glyphs, not only the PDF's logical ActualText strings.
      const text = pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("");
      if (narrow) {
        assert.ok(text.includes("#"), text);
        assert.ok(!text.includes("Feb"), text);
      } else {
        for (const date of ["1-Feb-11", "2-Feb-11", "3-Feb-11", "8-Feb-11", "9-Feb-11", "10-Feb-11"]) assert.ok(text.includes(date), text);
        assert.ok(!text.includes("#"), text);
      }
      if (reference) assert.equal(text, reference);
      reference = text;
    }
  });
}
