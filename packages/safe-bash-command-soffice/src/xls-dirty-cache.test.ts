import assert from "node:assert/strict";
import { test } from "node:test";
import * as XLSX from "@e965/xlsx";
import { defaultSsconvertLimits, type Workbook } from "@poe-code/spreadsheet-engine";
import { writeCfb } from "@poe-code/spreadsheet-format-xls/biff-write-binary";
import { readBiff } from "@poe-code/spreadsheet-format-xls/biff";
import { writeBiffStream } from "@poe-code/spreadsheet-format-xls/biff-write";
import { parseSimpleSeparatedRows } from "@poe-code/spreadsheet-format-csv/sync-table";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeFileCli, readZipArchiveEntries } from "./index.js";
import { calcFormulas } from "./spreadsheet.js";

const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }, clock: { now: () => Date.UTC(2031, 0, 2, 12) } };
// Conditional references and lookups from the native expense-workbook reproduction,
// reduced to two transaction rows so the complete command/API matrix stays fast.
for (const format of ["csv", "html", "xlsx"]) test(`recalculates dirty XLS references independently of caches (${format})`, async () => {
  let reference: Uint8Array | undefined;
  for (const cache of ["original", "empty", "42"]) {
    const referenceTo = (column: number) => `INDIRECT(ADDRESS(ROW()+1,${column},1,TRUE,"EXPENSES"))`;
    const formulas = [
      [3, `IF(${referenceTo(4)}=0,"",${referenceTo(4)})`],
      [4, `IF(${referenceTo(7)}=0,"",${referenceTo(7)})`],
      [7, `IF(${referenceTo(9)}=0,"",CONCATENATE(${referenceTo(9)}," ",${referenceTo(10)}))`],
      [11, `IF(${referenceTo(14)}="Yes","Y","")`],
      [12, `IF(${referenceTo(13)}=0,"",IF(ISNA(MATCH(${referenceTo(13)},PaymentTypesList,0)),${referenceTo(13)},INDEX(PaymentTypesKeys,MATCH(${referenceTo(13)},PaymentTypesList,0),0,1)))`],
      [60, `IF(${referenceTo(12)}=0,"",${referenceTo(12)})`]
    ] as const;
    const book: Workbook = { names: [
      { name: "PaymentTypesList", expression: "OFFSET(ExpenseTypes!$A$1,0,0,COUNTA(ExpenseTypes!$A$1:$A$4),1)" },
      { name: "PaymentTypesKeys", expression: "ExpenseTypes!$B$1:$B$4" }
    ], sheets: [
      { id: "expenses", name: "EXPENSES", cells: ([[8, "First"], [9, "Last"], [11, "Sample.pdf"], [12, "Card"], [13, "Yes"]] as const).map(([column, value]) =>
        ({ row: 11, column, value: { kind: "string", value } })) },
      { id: "email", name: "EmailXpenC", cells: [
        ...[9, 10].flatMap(row => formulas.map(([column, formula]) => ({ row, column, formula, formulaDirty: true,
          value: row === 9 && column === 3 && cache === "empty" ? { kind: "blank" as const }
            : { kind: "number" as const, value: row === 9 && column === 3 && cache === "42" ? 42 : 0 } }))),
        { row: 10, column: 0, formula: 'IF(BI11="","",BI11)', formulaDirty: false, value: { kind: "string", value: "stale dependent" } }
      ] },
      { id: "types", name: "ExpenseTypes", cells: [
        { row: 0, column: 0, value: { kind: "string", value: "Card" } },
        { row: 0, column: 1, value: { kind: "string", value: "CARD" } }
      ] }
    ] };
    const input = writeCfb(new Map([["Workbook", await writeBiffStream(book, 8, false, context)]]), context), before = input.slice();
    for (const route of ["map", "file", "command"]) {
      const files = new Map([["/input.xls", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.xls", input);
      const target = format === "csv" ? "csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,true,false,false,-1" : format;
      const args = ["--headless", "--convert-to", target, "--outdir", "/out", "/input.xls"];
      let stderr = "";
      const io = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
      const result = route === "map" ? await runSofficeCli(args, files) : route === "file"
        ? await runSofficeFileCli(args, { filesystem:fs, ...io })
        : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(args), signal: context.signal, stdin: toByteSource(""), ...io });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const path = format === "csv" ? "/out/input-EmailXpenC.csv" : `/out/input.${format}`;
      const output = route === "map" ? files.get(path)! : await readFuseFile(fs, path);
      assert.deepEqual(input, before);
      assert.deepEqual(route === "map" ? files.get("/input.xls") : await readFuseFile(fs, "/input.xls"), before);
      if (format === "csv") {
        const rows = parseSimpleSeparatedRows(new TextDecoder().decode(output), ",")!;
        for (const [column] of formulas) assert.equal(rows[9]![column], "", `${route}, ${cache}: row 10, column ${column}`);
        assert.equal(rows[10]![0], "Sample.pdf", "clean dependent");
        for (const [column, value] of [[3, ""], [4, ""], [7, "First Last"], [11, "Y"], [12, "CARD"], [60, "Sample.pdf"]] as const)
          assert.equal(rows[10]![column], value, `${route}, ${cache}: row 11, column ${column}`);
      } else if (format === "xlsx") {
        const book = XLSX.read(output.slice());
        assert.deepEqual(book.SheetNames, ["EXPENSES", "EmailXpenC", "ExpenseTypes"]);
        for (const address of ["D10", "E10", "H10", "L10", "M10", "BI10"]) assert.equal(book.Sheets.EmailXpenC![address]!.v, "", address);
        for (const [address, value] of [["A11", "Sample.pdf"], ["H11", "First Last"], ["L11", "Y"], ["M11", "CARD"], ["BI11", "Sample.pdf"]] as const)
          assert.equal(book.Sheets.EmailXpenC![address]!.v, value, address);
        // The workbook model uses Gnumeric IF/ADDRESS/INDEX; XLSX names that dialect explicitly.
        for (const [column, formula] of formulas) assert.equal(book.Sheets.EmailXpenC![XLSX.utils.encode_cell({ r: 9, c: column })]!.f,
          formula.replaceAll("IF(", "_xlfngnumeric.IF(").replaceAll("ADDRESS(", "_xlfngnumeric.ADDRESS(").replaceAll("INDEX(", "_xlfngnumeric.INDEX("));
      } else {
        const html = new TextDecoder().decode(output);
        assert.ok(!html.includes("stale dependent"));
        assert.ok(html.includes("First Last"));
        assert.ok(html.includes("Sample.pdf"));
      }
      if (reference) assert.deepEqual(format === "xlsx" ? readZipArchiveEntries(output) : output,
        format === "xlsx" ? readZipArchiveEntries(reference) : reference, `${route}, ${cache}: output must not depend on stale caches`);
      reference = output;
    }
  }
});

for (const format of ["csv", "html", "xlsx"]) test(`recalculates nested XLS clocks and dependents (${format})`, async t => {
  t.mock.method(Date, "now", context.clock.now);
  const workbook = await writeBiffStream({ sheets: [{ id: "time", name: "Time", cells: [
    { row: 0, column: 0, formula: "=NOW()-TODAY()", formulaDirty: true, value: { kind: "number", value: 46358 } },
    { row: 0, column: 1, formula: "=A1*24", formulaDirty: true, value: { kind: "number", value: 1112592 } }
  ] }] }, 8, false, context);
  const input = writeCfb(new Map([["Workbook", workbook]]), context);
  const book = await readBiff(input, context);
  assert.equal(book.sheets[0]!.cells[0]!.formulaDirty, true);
  for (const route of ["map", "file", "command"]) {
    const files = new Map([["/input.xls", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xls", input);
    const args = ["--convert-to", format, "--outdir", "/out", "/input.xls"];
    let stderr = "";
    const io = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
    const result = route === "map" ? await runSofficeCli(args, files) : route === "file"
      ? await runSofficeFileCli(args, { filesystem:fs, ...io })
      : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: context.signal, stdin: toByteSource(""), ...io });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "map" ? files.get(`/out/input.${format}`)! : await readFuseFile(fs, `/out/input.${format}`);
    if (format === "xlsx") {
      const sheet = XLSX.read(output.slice()).Sheets.Time!;
      assert.equal(sheet.A1.v, 0.5);
      assert.equal(sheet.B1.v, 12);
      assert.equal(sheet.A1.f, "NOW()-TODAY()");
    } else {
      const text = new TextDecoder().decode(output);
      assert.ok(text.includes("0.5"), text);
      assert.ok(text.includes("12"), text);
      assert.ok(!text.includes("46358"), text);
    }
  }
});

for (const formula of [
  'IF(A1=0,"",DAY(A1))', 'IF(A1=0,"",UNKNOWN(A1))', 'SUMIF(A1:A2,"a.*",B1:B2)', 'WEEKNUM(A1,21)',
  'IF(A1=0,"",Unsafe)', 'IF(A1=0,"",Nested)', 'IF(A1=0,"",Cycle)',
  'MATCH(A1,A1:A2,1)', 'INDIRECT("[external.xls]Sheet1!A1")', 'ADDRESS(1,1,8)',
  'INDIRECT(ADDRESS(1,1,1,FALSE))', 'IF(A1=0,"",[external.xls]Sheet1!A1)'
]) {
  test(`retains dirty dialect-sensitive cache and its dependent: ${formula}`, async () => {
    const value = { kind: "number" as const, value: 987654 };
    const book: Workbook = { names: [
      { name: "Unsafe", expression: "DAY(A1)" }, { name: "Nested", expression: "Unsafe" }, { name: "Cycle", expression: "Cycle" }
    ], sheets: [{ id: "s", name: "Sheet1", cells: [
      { row: 0, column: 0, value: { kind: "number", value: 1 } },
      { row: 0, column: 1, formula, formulaDirty: true, value, cachedResult: value },
      { row: 0, column: 2, formula: "B1+1", formulaDirty: true, value, cachedResult: value }
    ] }] };
    const calculated = await calcFormulas({ kind: "stream", filename: "input.xls", source: [] }).recalculate(book, context);
    assert.deepEqual(calculated.sheets[0]!.cells[1], book.sheets[0]!.cells[1]);
    assert.equal(calculated.sheets[0]!.cells[2]!.value.kind, "number");
    assert.equal(calculated.sheets[0]!.cells[2]!.value.value, 987655);
  });
}
