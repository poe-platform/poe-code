import assert from "node:assert/strict";
import { it } from "node:test";
import * as XLSX from "@e965/xlsx";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

const cases: [string, number | string | boolean, string, string][] = [
  ["price", 1234.5, "$#,##0.00", "$1,234.50"],
  ["share", 0.256, "0%", "26%"],
  ["code", 7, "00000", "00007"],
  ["rate", 1, "0.00", "1.00"],
  ["loss", -1234.5, "#,##0.00;(#,##0.00)", "(1,234.50)"],
  ["thousands", 1234567, "#,##0", "1,234,567"],
  ["negative", -12.5, "0.00", "-12.50"],
  ["zero", 0, '0.00;[Red](0.00);"zero"', "zero"],
  ["literal", 12.345, '0.00" days"', "12.35 days"],
  ["currency tag", 12.5, "[$€-407]0.00", "€12.50"],
  ["formula", 0.256, "0.00%", "25.60%"],
  ["text", "7", "00000", "7"],
  ["boolean", true, "0.00", "TRUE"],
  ["general", 12.345, "General", "12.345"],
  ["date", 45292, "yyyy-mm-dd", "2024-01-01"],
  ["hidden", 42, ";;;", ""]
];

for (const route of ["sync", "async", "file"]) {
  for (const spec of ["csv:Text - txt - csv (StarCalc):44,34,76",
    "csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,true",
    "html"]) {
    it(`exports XLSX number formats (${route}, ${spec})`, async () => {
      const sheet = XLSX.utils.aoa_to_sheet([["label", "value"], ...cases.map(([label, value]) => [label, value])]);
      cases.forEach(([label, , pattern], index) => {
        const cell = sheet[`B${index + 2}`]!;
        cell.z = pattern;
        if (label === "formula") cell.f = "256/1000";
      });
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book, sheet, "Formats");
      const bytes = new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" }));
      const args = ["--headless", "--convert-to", spec, "/formats.xlsx"];
      const extension = spec.split(":")[0]!;
      let output: Uint8Array;
      if (route === "file") {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/formats.xlsx", bytes);
        const result = await runSofficeFileCli(args, { filesystem:fs, stdout: { async write() {} }, stderr: { async write() {} } });
        assert.equal(result.exitCode, 0);
        output = await readFuseFile(fs, `/formats.${extension}`);
      } else {
        const files = new Map([["/formats.xlsx", bytes]]);
        const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
        assert.equal(result.exitCode, 0, result.stderr);
        output = files.get(`/formats.${extension}`)!;
      }
      const text = new TextDecoder().decode(output);
      const displayed = spec !== "csv" && !spec.endsWith(",false");
      const rows = [["label", "value"], ...cases.map(([label, value, , formatted]) =>
        [label, displayed ? formatted : label === "share" || label === "formula" ? "25.6%" : label === "date" ? "2024-01-01" : typeof value === "boolean" ? "TRUE" : String(value)])];
      if (extension === "csv") assert.equal(text, rows.map(row => row.map(value => value.includes(",") ? `"${value}"` : value).join(",")).join("\n") + "\n");
      else assert.deepEqual(parseHtmlBlocks(text).find(block => block.kind === "table")?.rows, rows);
    });
  }
}
