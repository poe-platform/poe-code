import assert from "node:assert/strict";
import { it } from "node:test";
import * as XLSX from "@e965/xlsx";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { xlsxDisplayText } from "./xlsx-dates.js";
import { parseHtmlBlocks } from "./html.js";
import { runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

for (const date1904 of [false, true]) for (const format of ["csv", "html"]) {
  for (const route of ["sync", "async", "file"]) it(`exports styled XLSX dates to ${format} (${route}, 1904=${date1904})`, async () => {
    const sheet = XLSX.utils.aoa_to_sheet([["Date", "Number", "Formula"], [date1904 ? 43830 : 45292, 12.345, 42], [date1904 ? 43831 : 45293, 0.5, 7]]);
    sheet.A2!.z = sheet.A3!.z = "yyyy-mm-dd";
    sheet.B2!.z = '0.00';
    sheet.C2!.f = "40+2";
    const book = XLSX.utils.book_new();
    book.Workbook = { WBProps: { date1904 } };
    XLSX.utils.book_append_sheet(book, sheet, "Dates");
    const bytes = new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }));
    const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/date.xlsx"];
    let output: Uint8Array;
    if (route === "file") {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/date.xlsx", bytes);
      const result = await runSofficeFileCli(args, { filesystem:fs, stdout: { async write() {} }, stderr: { async write() {} } });
      assert.equal(result.exitCode, 0);
      output = await readFuseFile(fs, `/out/date.${format}`);
    } else {
      const files = new Map([["/date.xlsx", bytes]]);
      const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get(`/out/date.${format}`)!;
    }
    const text = new TextDecoder().decode(output);
    if (format === "csv") assert.equal(text, "Date,Number,Formula\n2024-01-01,12.345,42\n2024-01-02,0.5,7\n");
    else assert.deepEqual(parseHtmlBlocks(text).find(block => block.kind === "table")?.rows,
      [["Date", "Number", "Formula"], ["2024-01-01", "12.35", "42"], ["2024-01-02", "0.5", "7"]]);
  });
}

for (const run of [runSofficeCliSync, runSofficeCli]) it(`preserves built-in and custom date displays (${run.name})`, async () => {
  const sheet = XLSX.utils.aoa_to_sheet([[45292, 45292.5, 0.5, 12.345, "45292"]]);
  ["m/d/yy", 'yyyy-mm-dd" at "hh:mm', "h:mm", '0.00" days"', "yyyy-mm-dd"].forEach((format, column) => {
    sheet[XLSX.utils.encode_cell({ r: 0, c: column })]!.z = format;
  });
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Dates");
  const files = new Map([["/dates.xlsx", new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }))]]);
  const result = await run(["--convert-to", "csv:Text - txt - csv (StarCalc):44,34,76", "/dates.xlsx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(files.get("/dates.csv")), "1/1/2024,2024-01-01 at 12:00,12:00,12.35 days,45292\n");
});

for (const route of ["sync", "async", "file"]) for (const date1904 of [false, true]) {
  for (const spec of ["csv", "csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,true", "html"]) {
    it(`preserves centuries in built-in short dates (${route}, 1904=${date1904}, ${spec})`, async () => {
      const sheet = XLSX.utils.aoa_to_sheet([[45306, 45306.5, 8781, 45306, 45306].map(value => value - (date1904 ? 1462 : 0))]);
      ["m/d/yy", "m/d/yy h:mm", "m/d/yy", "yyyy-mm-dd", "mm/dd/yy"].forEach((format, column) => {
        sheet[XLSX.utils.encode_cell({ r: 0, c: column })]!.z = format;
      });
      const book = XLSX.utils.book_new();
      book.Workbook = { WBProps: { date1904 } };
      XLSX.utils.book_append_sheet(book, sheet, "Dates");
      const bytes = new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }));
      const args = ["--headless", "--convert-to", spec, "/dates.xlsx"];
      const extension = spec === "html" ? "html" : "csv";
      let output: Uint8Array;
      if (route === "file") {
        const filesystem = createMemoryFuseFileSystem();
        await writeFuseFile(filesystem, "/dates.xlsx", bytes);
        const result = await runSofficeFileCli(args, { filesystem:filesystem, stdout: { async write() {} }, stderr: { async write() {} } });
        assert.equal(result.exitCode, 0);
        output = await readFuseFile(filesystem, `/dates.${extension}`);
      } else {
        const files = new Map([["/dates.xlsx", bytes]]);
        const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
        assert.equal(result.exitCode, 0, result.stderr);
        output = files.get(`/dates.${extension}`)!;
      }
      const values = spec === "csv"
        ? ["01/15/2024", "01/15/2024 12:00:00", "01/15/1924", "2024-01-15", "01/15/2024"]
        : ["1/15/2024", "1/15/2024 12:00", "1/15/1924", "2024-01-15", "01/15/24"];
      const text = new TextDecoder().decode(output);
      if (extension === "csv") assert.equal(text, `${values.join(",")}\n`);
      else assert.deepEqual(parseHtmlBlocks(text).find(block => block.kind === "table")?.rows, [values]);
    });
  }
}

for (const [value, format, expected] of [
  [0.23400499999999999, "h:mm:ss;@", "05:36:58.032"],
  [0.65400539999999996, "h:mm:ss;@", "15:41:46.06656"],
  [20191.1234567 / 86400, "h:mm:ss", "05:36:31.1234567"],
  [20191.9876543 / 86400, "h:mm:ss", "05:36:31.9876543"],
  [1 + 20191.06656 / 86400, "[h]:mm:ss", "29:36:31.06656"],
  [-20191.06656 / 86400, "[h]:mm:ss", "-05:36:31.06656"],
  [45306 + 20191.06656 / 86400, "yyyy-mm-dd hh:mm:ss", "2024-01-15 05:36:31"],
  [20191.2 / 86400, "h:mm:ss", "05:36:31.20"],
  [20191 / 86400, "h:mm:ss", "05:36:31 AM"]
] as const) {
  it(`preserves standard CSV time precision for ${value} (${format})`, () => {
    assert.equal(xlsxDisplayText(String(value), format, false, false), expected);
  });
}

for (const date1904 of [false, true]) for (const format of [14, 22, "yyyy-mm-dd hh:mm:ss"]) {
  for (const [serial, expected] of [
    [42796.284856015031, "03/02/2017 06:50:11"],
    [42536.515057493059, "06/15/2016 12:21:40"],
    [42796 + 11.3 / 86400, "03/02/2017 00:00:11"],
    [42796.99999652778, "03/02/2017 23:59:59"]
  ] as const) {
    it(`truncates standard CSV date seconds (${serial}, ${format}, 1904=${date1904})`, () => {
      const value = serial - (date1904 ? 1462 : 0);
      const [date, time] = expected.split(" ");
      const [month, day, year] = date!.split("/");
      assert.equal(xlsxDisplayText(String(value), format, date1904, false),
        typeof format === "string" ? `${year}-${month}-${day} ${time}` : expected);
    });
  }
}
