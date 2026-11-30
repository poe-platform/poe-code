import assert from "node:assert/strict";
import { it } from "node:test";
import * as XLSX from "@e965/xlsx";
import { PdfDocument } from "@poe-code/pdf-ast";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { xlsxMetadata } from "./xlsx-parts.js";
import { createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

for (const date1904 of [false, true]) for (const route of ["sync", "async", "file"]) {
  it(`prints XLSX display formats in PDF (${route}, 1904=${date1904})`, async () => {
    const serial = date1904 ? 43844 : 45306;
    const cells: [string, number | string, string, string][] = [
      ["due", serial, "yyyy-mm-dd", "2024-01-15"],
      ["sent", serial + 0.5625, "yyyy-mm-dd hh:mm", "2024-01-15 13:30"],
      ["at", 0.5625, "hh:mm", "13:30"],
      ["amount", 1234.5, "$#,##0.00", "$1,234.50"],
      ["cached formula", 0.25, "0%", "25%"],
      ["plain number", 1234.5, "General", "1234.5"],
      ["literal text", "45306", "yyyy-mm-dd", "45306"],
      ["short date", serial, "m/d/yy", "1/15/2024"],
      ["short datetime", serial + 0.5, "m/d/yy h:mm", "1/15/2024 12:00"],
      ["old date", 8781 - (date1904 ? 1462 : 0), "m/d/yy", "1/15/1924"],
      ["old datetime", 8781.5 - (date1904 ? 1462 : 0), "m/d/yy h:mm", "1/15/1924 12:00"],
      ["custom short date", serial, "mm/dd/yy", "01/15/24"],
      ["custom short datetime", serial + 0.5, "mm/dd/yy h:mm", "01/15/24 12:00"]
    ];
    const sheet = XLSX.utils.aoa_to_sheet([["Field", "Value"], ...cells.map(([label, value]) => [label, value])]);
    sheet["!cols"] = [{ wch: 24 }, { wch: 28 }];
    cells.forEach(([, , format], index) => { sheet[`B${index + 2}`]!.z = format; });
    sheet.B6!.f = "1/4";
    const book = XLSX.utils.book_new();
    book.Workbook = { WBProps: { date1904 } };
    XLSX.utils.book_append_sheet(book, sheet, "Invoice");
    const bytes = new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }));
    const args = ["--headless", "--convert-to", "pdf:calc_pdf_Export", "/invoice.xlsx"];
    let output: Uint8Array;
    if (route === "file") {
      const filesystem = new MemoryFileSystem();
      await filesystem.writeFile("/invoice.xlsx", bytes);
      const result = await runSofficeFileCli(args, { filesystem, stdout: { async write() {} }, stderr: { async write() {} } });
      assert.equal(result.exitCode, 0);
      output = await filesystem.readFile("/invoice.pdf");
    } else {
      const files = new Map([["/invoice.xlsx", bytes]]);
      const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get("/invoice.pdf")!;
    }
    const text = PdfDocument.load(output).extractText();
    const values = text.split("\n").filter(line => line.trim());
    for (const [label, , , expected] of cells) {
      const index = values.indexOf(label);
      assert.ok(index >= 0, text);
      assert.equal(values[index + 1], expected, `${label}\n${text}`);
    }
    assert.ok(!text.includes(String(serial + 0.5625)), text);
    assert.ok(!text.includes("0.5625"), text);
  });
}

it("distinguishes custom yy formats from built-ins and respects conditional overrides", async () => {
  const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const bytes = createStoredZipArchive(Object.fromEntries(Object.entries({
    ...xlsxMetadata("Dates"),
    "xl/styles.xml": `<styleSheet xmlns="${ns}"><numFmts><numFmt numFmtId="164" formatCode="m/d/yy"/><numFmt numFmtId="165" formatCode="m/d/yy h:mm"/></numFmts><fonts><font><sz val="11"/></font></fonts><cellXfs><xf numFmtId="14"/><xf numFmtId="22"/><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs><dxfs><dxf><numFmt numFmtId="164" formatCode="m/d/yy"/></dxf></dxfs></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}"><cols><col min="1" max="1" width="30" customWidth="1"/></cols><sheetData>${[0, 1, 2, 3, 0].map((style, i) => `<row r="${i + 1}"><c r="A${i + 1}" s="${style}"><v>45306.5</v></c></row>`).join("")}</sheetData><conditionalFormatting sqref="A5"><cfRule type="cellIs" operator="greaterThan" dxfId="0" priority="1"><formula>0</formula></cfRule></conditionalFormatting></worksheet>`
  }).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
  const files = new Map([["/dates.xlsx", bytes]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/dates.xlsx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const values = PdfDocument.load(files.get("/dates.pdf")!).extractText().split("\n").filter(line => line.trim());
  assert.deepEqual(values, ["1/15/2024", "1/15/2024 12:00", "1/15/24", "1/15/24 12:00", "1/15/24"]);
  assert.deepEqual(files.get("/dates.xlsx"), bytes);
});
