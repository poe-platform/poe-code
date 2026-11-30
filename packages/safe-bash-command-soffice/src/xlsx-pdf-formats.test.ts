import assert from "node:assert/strict";
import { it } from "node:test";
import * as XLSX from "@e965/xlsx";
import { PdfDocument } from "@poe-code/pdf-ast";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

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
      ["literal text", "45306", "yyyy-mm-dd", "45306"]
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
