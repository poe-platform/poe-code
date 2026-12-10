import assert from "node:assert/strict";
import { it } from "node:test";
import * as XLSX from "@e965/xlsx";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const cases: [string, number | string, string, string][] = [
  ["share", 0.256, "0%", "25.6%"],
  ["growth", 1.5, "0.00%", "150%"],
  ["negative", -0.125, "0.00%;[Red](0.00%)", "-12.5%"],
  ["zero", 0, "0.00%", "0%"],
  ["precision", 0.123456789012345, "0%", "12.3456789012345%"],
  ["plain", 0.256, "General", "0.256"],
  ["meeting", 0.5625, "hh:mm", "01:30:00 PM"],
  ["midnight", 0, "hh:mm:ss", "12:00:00 AM"],
  ["due", 45306, "dd/mm/yyyy", "01/15/2024"],
  ["iso", 45306, "yyyy-mm-dd", "2024-01-15"],
  ["date with time", 45306.5625, "dd/mm/yyyy", "01/15/2024 13:30:00"],
  ["iso with time", 45306.5625, "yyyy-mm-dd", "2024-01-15 13:30:00"],
  ["month", 45306, "mmm", "01/15/2024"],
  ["elapsed", 1.5625, "[h]:mm:ss", "37:30:00"],
  ["sub-day elapsed", 0.5, "[h]:mm:ss", "12:00:00 PM"],
  ["negative elapsed", -0.5, "[h]:mm:ss", "-12:00:00"],
  ["one-day elapsed", 1, "[h]:mm:ss", "24:00:00"],
  ["multi-day elapsed", 59.5, "[h]:mm:ss", "1428:00:00"],
  ["early-date elapsed", 60.25, "[h]:mm:ss", "1446:00:00"],
  ["later elapsed", 61.25, "[h]:mm:ss", "1470:00:00"],
  ["price", 1234.5, "$#,##0.00", "1234.5"],
  ["literal", 0.256, '0.00"%"', "0.256"],
  ["escaped", 0.256, "0.00\\%", "0.256"],
  ["text", "0.256", "0%", "0.256"],
  ["formula", 0.256, "0%", "25.6%"]
];

for (const route of ["sync", "async", "file"]) for (const date1904 of [false, true]) {
  for (const spec of ["csv", "csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,false"]) {
    it(`exports standard XLSX cell types (${route}, 1904=${date1904}, ${spec})`, async () => {
      const sheet = XLSX.utils.aoa_to_sheet([["label", "value"], ...cases.map(([label, value]) =>
        [label, date1904 && (typeof value === "number" && value >= 43830) ? Number(value) - 1462 : value])]);
      cases.forEach(([label, , format], index) => {
        sheet[`B${index + 2}`]!.z = format;
        if (label === "formula") sheet[`B${index + 2}`]!.f = "256/1000";
      });
      const book = XLSX.utils.book_new();
      book.Workbook = { WBProps: { date1904 } };
      XLSX.utils.book_append_sheet(book, sheet, "Types");
      const bytes = new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }));
      const args = ["--headless", "--convert-to", spec, "/types.xlsx"];
      let output: Uint8Array;
      if (route === "file") {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/types.xlsx", bytes);
        const result = await runSofficeFileCli(args, { filesystem:fs, stdout: { async write() {} }, stderr: { async write() {} } });
        assert.equal(result.exitCode, 0);
        output = await readFuseFile(fs, "/types.csv");
      } else {
        const files = new Map([["/types.xlsx", bytes]]);
        const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
        assert.equal(result.exitCode, 0, result.stderr);
        output = files.get("/types.csv")!;
      }
      assert.equal(new TextDecoder().decode(output), "label,value\n" + cases.map(([label, , , expected]) => `${label},${expected}\n`).join(""));
    });
  }
}

for (const selected of [2, -1]) {
  for (const saveAsShown of [false, true]) it(`exports elapsed durations (sheet=${selected}, shown=${saveAsShown})`, async () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["overview"]]), "Overview");
    const sheet = XLSX.utils.aoa_to_sheet([0.5, 1, 59.5, 60.25, 61.25].map(value => [value, value]));
    for (let row = 1; row <= 5; row++) {
      sheet[`A${row}`]!.z = "[h]:mm:ss";
      sheet[`B${row}`]!.z = "hh:mm:ss";
    }
    XLSX.utils.book_append_sheet(book, sheet, "Data");
    const files = new Map([["/elapsed.xlsx", new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }))]]);
    const result = await runSofficeCli(["--headless", "--convert-to",
      `csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,${saveAsShown},false,false,${selected}`,
      "/elapsed.xlsx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const expected = saveAsShown
      ? "12:00:00,12:00:00\n24:00:00,00:00:00\n1428:00:00,12:00:00\n1446:00:00,06:00:00\n1470:00:00,06:00:00\n"
      : '"12:00:00 PM","12:00:00 PM"\n24:00:00,24:00:00\n1428:00:00,1428:00:00\n1446:00:00,1446:00:00\n1470:00:00,1470:00:00\n';
    assert.equal(new TextDecoder().decode(files.get("/elapsed-Data.csv")), expected);
    if (selected === -1) assert.equal(new TextDecoder().decode(files.get("/elapsed-Overview.csv")), "overview\n");
  });
}
