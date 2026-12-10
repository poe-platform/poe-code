import assert from "node:assert/strict";
import { it } from "node:test";
import * as XLSX from "@e965/xlsx";
import { xlsxDisplayText } from "./xlsx-dates.js";
import { xlsxFormatting } from "./spreadsheet.js";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeFileCli } from "./index.js";

for (const date1904 of [false, true]) for (const target of ["csv", "pdf"]) {
  it(`uses Calc's early date epoch in ${target}, 1904=${date1904}, across all routes`, async () => {
    const serials = [0, 1, 59, 60, 61];
    const dates = date1904
      ? ["1904-01-01", "1904-01-02", "1904-02-29", "1904-03-01", "1904-03-02"]
      : ["1899-12-30", "1899-12-31", "1900-02-27", "1900-02-28", "1900-03-01"];
    const controls: [number, string, string][] = [
      [60.5, "yyyy-mm-dd hh:mm:ss", dates[3]! + " 12:00:00"],
      [60, "mmm", date1904 ? "Mar" : "Feb"],
      [60, '[>=60]yyyy-mm-dd;"small"', dates[3]!],
      [1, 'd/m/yy\\ h:mm\\ AM/PM;@', date1904 ? "2/1/04 12:00 AM" : "31/12/99 12:00 AM"],
      [59.999999, "yyyy-mm-dd hh:mm:ss", (date1904 ? "1904-02-29" : "1900-02-27") + " 23:59:59"],
      [60.999999, "yyyy-mm-dd hh:mm:ss", dates[3]! + " 23:59:59"],
      [30000.999999, "yyyy-mm-dd hh:mm:ss", (date1904 ? "1986-02-19" : "1982-02-18") + " 23:59:59"],
      [59.9999999999, "yyyy-mm-dd hh:mm:ss", dates[3]! + " 23:59:59"],
      [30000.67, "yyyy-mm-dd hh:mm", date1904 ? "1986-02-19 16:04" : "1982-02-18 16:04"],
      [0.5, "hh:mm", "12:00"], [60.5, "[h]:mm:ss", "1452:00:00"], [60, '0" days"', "60 days"]
    ];
    const rows: [number, string, string][] = [...serials.map((value, i): [number, string, string] => [value, "yyyy-mm-dd", dates[i]!]), ...controls];
    const sheet = XLSX.utils.aoa_to_sheet(rows.map(([value]) => [value]));
    rows.forEach(([, format], i) => { sheet[`A${i + 1}`]!.z = format; });
    sheet["!cols"] = [{ wch: 35 }];
    const book = XLSX.utils.book_new();
    book.Workbook = { WBProps: { date1904 } };
    XLSX.utils.book_append_sheet(book, sheet, "Dates");
    const bytes = new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }));
    const args = ["--convert-to", target === "pdf" ? target : "csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,true,false,false,1", "/dates.xlsx"];
    const path = target === "pdf" ? "/dates.pdf" : "/dates-Dates.csv";
    const outputs: Uint8Array[] = [];
    {
      const files = new Map([["/dates.xlsx", bytes]]);
      const result = await runSofficeCli(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(files.get("/dates.xlsx"), bytes);
      outputs.push(files.get(path)!);
    }
    const filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/dates.xlsx", bytes);
    const result = await runSofficeFileCli(args, { filesystem:filesystem, stdout: { async write() {} }, stderr: { async write() {} } });
    assert.equal(result.exitCode, 0);
    outputs.push(await readFuseFile(filesystem, path));
    const command = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs:filesystem, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write() {} }
    });
    assert.equal(command.exitCode, 0);
    assert.ok(Buffer.from(outputs[0]!).equals(Buffer.from(await readFuseFile(filesystem, path))), "command/async byte parity");
    if (target === "csv") assert.deepEqual(outputs[0], outputs[1]);
    for (const output of outputs) {
      const text = target === "pdf" ? PdfDocument.load(output).extractText() : new TextDecoder().decode(output);
      const values = target === "pdf" ? text.split("\n").filter(line => line.trim())
        : (XLSX.utils.sheet_to_json(XLSX.read(text, { type: "string", raw: true }).Sheets.Sheet1!, { header: 1 }) as string[][]).flat();
      assert.deepEqual(values, rows.map(([, , expected]) => expected));
    }
  });
}

it("keeps typed dates in the engine epoch and adapts only numeric calendar displays", async () => {
  const context = {
    signal: new AbortController().signal, environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: Infinity, outputBytes: Infinity, cells: Infinity, sheets: Infinity, operations: Infinity }, own() {}
  };
  assert.equal(await xlsxFormatting.format({ kind: "number", value: 1, format: "date" }, "yyyy-mm-dd", context), "1900-01-01");
  assert.equal(xlsxDisplayText("60.99999999", "yyyy-mm-dd hh:mm:ss", false), "1900-02-28 23:59:59");
  assert.equal(xlsxDisplayText("0", 'yyyy-mm-dd;yyyy-mm-dd;"zero"', false), "zero");
  assert.equal(xlsxDisplayText("-1", "yyyy-mm-dd", false), "1899-12-29");
  assert.equal(xlsxDisplayText("60", "yyyy-mm-dd", false, false), "1900-02-28");
});

for (const shown of [false, true]) for (const date1904 of [false, true]) {
  it(`keeps Calc calendar and clock precision independent (shown=${shown}, 1904=${date1904})`, () => {
    const cases: [number, string][] = [
      [59.99999, "1900-02-27 23:59:59"],
      [59.999999, "1900-02-27 23:59:59"],
      [59.99999999, "1900-02-27 23:59:59"],
      [59.999999999, "1900-02-28 23:59:59"],
      [59.9999999999, "1900-02-28 23:59:59"],
      [60.999999, "1900-02-28 23:59:59"],
      [30000.999999, "1982-02-18 23:59:59"],
      [30000.5, "1982-02-18 12:00:00"],
      [0.5, "1899-12-30 12:00:00"],
      [60.5, "1900-02-28 12:00:00"],
      [-1.25, "1899-12-28 18:00:00"],
      [61.25, "1900-03-01 06:00:00"]
    ];
    for (const [serial, expected] of cases) {
      assert.equal(xlsxDisplayText(String(serial - (date1904 ? 1462 : 0)), "yyyy-mm-dd hh:mm:ss", date1904, shown), expected, String(serial));
    }
  });
}

it("preserves fractional date seconds and leaves time-only rounding intact", () => {
  assert.equal(xlsxDisplayText("59.999999", "yyyy-mm-dd hh:mm:ss.000", false), "1900-02-27 23:59:59.914");
  assert.equal(xlsxDisplayText("59.9999999999", "yyyy-mm-dd hh:mm:ss.000", false), "1900-02-28 23:59:59.999");
  assert.equal(xlsxDisplayText("0.999999", "hh:mm:ss", false), "00:00:00");
  assert.equal(xlsxDisplayText("60.999999", "[h]:mm:ss", false), "1464:00:00");
  assert.equal(xlsxDisplayText("30000.999999", '0.000000', false), "30000.999999");
});
