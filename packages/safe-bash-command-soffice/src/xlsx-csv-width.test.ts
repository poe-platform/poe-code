import assert from "node:assert/strict";
import { it } from "node:test";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const fixtures = [
  {
    name: "trailing empty cells",
    rows: '<row><c t="inlineStr"><is><t>id</t></is></c><c t="inlineStr"><is><t>name</t></is></c><c t="inlineStr"><is><t>phone</t></is></c><c t="inlineStr"><is><t>note</t></is></c></row>' +
      '<row><c><v>1</v></c><c t="inlineStr"><is><t>Alice</t></is></c><c t="inlineStr"><is><t>555-0100</t></is></c><c t="inlineStr"><is><t>vip</t></is></c></row>' +
      '<row><c><v>2</v></c><c t="inlineStr"><is><t>Bob</t></is></c></row><row><c><v>3</v></c></row>',
    csv: "id,name,phone,note\n1,Alice,555-0100,vip\n2,Bob,,\n3,,,\n",
    quoted: "'id';'name';'phone';'note'\n'1';'Alice';'555-0100';'vip'\n'2';'Bob';'';''\n'3';'';'';''\n"
  },
  {
    name: "a later sparse row establishes the width",
    rows: '<row><c t="inlineStr"><is><t>name</t></is></c></row>' +
      '<row><c r="D2" t="inlineStr"><is><t>O&apos;Brien</t></is></c></row>' +
      '<row><c r="A3"/></row><row><c><v>0</v></c></row>',
    csv: "name,,,\n,,,O'Brien\n,,,\n0,,,\n",
    quoted: "'name';'';'';''\n'';'';'';'O''Brien'\n'';'';'';''\n'0';'';'';''\n"
  }
];

for (const route of ["async", "sync", "file"]) for (const fixture of fixtures) for (const quoteAll of [false, true]) {
  it(`${route} pads XLSX CSV rows to the sheet width: ${fixture.name}, quoteAll=${quoteAll}`, async () => {
    const bytes = createStoredZipArchive({
      "xl/worksheets/sheet1.xml": new TextEncoder().encode(`<worksheet><sheetData>${fixture.rows}</sheetData></worksheet>`)
    });
    const args = ["--headless", "--convert-to", quoteAll ? "csv:Text - txt - csv (StarCalc):59,39,0,0,0,0,true" : "csv", "/ragged.xlsx"];
    const files = new Map([["/ragged.xlsx", bytes]]);
    const fs = new MemoryFileSystem();
    await fs.writeFile("/ragged.xlsx", bytes);
    const result = await (route === "file"
      ? runSofficeFileCli(args, { filesystem: fs, stdout: { async write() {} }, stderr: { async write() {} } })
      : (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files));
    assert.equal(result.exitCode, 0);
    const output = route === "file" ? await fs.readFile("/ragged.csv") : files.get("/ragged.csv");
    assert.equal(new TextDecoder().decode(output), quoteAll ? fixture.quoted : fixture.csv);
  });
}
