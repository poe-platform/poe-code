import assert from "node:assert/strict";
import { it } from "node:test";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { xlsxMetadata } from "./xlsx-parts.js";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const fixtures = [
  {
    name: "trailing empty cells",
    rows: '<row><c t="inlineStr"><is><t>id</t></is></c><c t="inlineStr"><is><t>name</t></is></c><c t="inlineStr"><is><t>phone</t></is></c><c t="inlineStr"><is><t>note</t></is></c></row>' +
      '<row><c><v>1</v></c><c t="inlineStr"><is><t>Alice</t></is></c><c t="inlineStr"><is><t>555-0100</t></is></c><c t="inlineStr"><is><t>vip</t></is></c></row>' +
      '<row><c><v>2</v></c><c t="inlineStr"><is><t>Bob</t></is></c></row><row><c><v>3</v></c></row>',
    csv: "id,name,phone,note\n1,Alice,555-0100,vip\n2,Bob,,\n3,,,\n",
    quoted: "'id';'name';'phone';'note'\n1;'Alice';'555-0100';'vip'\n2;'Bob';;\n3;;;\n"
  },
  {
    name: "a later sparse row establishes the width",
    rows: '<row><c t="inlineStr"><is><t>name</t></is></c></row>' +
      '<row><c r="D2" t="inlineStr"><is><t>O&apos;Brien</t></is></c></row>' +
      '<row><c r="A3"/></row><row><c><v>0</v></c></row>',
    csv: "name,,,\n,,,O'Brien\n,,,\n0,,,\n",
    quoted: "'name';;;\n;;;'O''Brien'\n;;;\n0;;;\n"
  }
];

for (const route of ["async", "sync", "file"]) for (const fixture of fixtures) for (const quoteAll of [false, true]) {
  it(`${route} pads XLSX CSV rows to the sheet width: ${fixture.name}, quoteAll=${quoteAll}`, async () => {
    const bytes = createStoredZipArchive({
      "xl/worksheets/sheet1.xml": new TextEncoder().encode(`<worksheet><sheetData>${fixture.rows}</sheetData></worksheet>`)
    });
    const args = ["--headless", "--convert-to", quoteAll ? "csv:Text - txt - csv (StarCalc):59,39,0,0,0,0,true" : "csv", "/ragged.xlsx"];
    const files = new Map([["/ragged.xlsx", bytes]]);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/ragged.xlsx", bytes);
    const result = await (route === "file"
      ? runSofficeFileCli(args, { filesystem:fs, stdout: { async write() {} }, stderr: { async write() {} } })
      : (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files));
    assert.equal(result.exitCode, 0);
    const output = route === "file" ? await readFuseFile(fs, "/ragged.csv") : files.get("/ragged.csv");
    assert.equal(new TextDecoder().decode(output), quoteAll ? fixture.quoted : fixture.csv);
  });
}

for (const route of ["async", "sync", "file", "command"]) for (const [name, cell, tail] of [
  ["styled blank", '<c r="C2" s="1"/>', ""],
  ["unstyled blank", '<c r="C2"/>', ""],
  ["empty value", '<c r="C2"><v/></c>', ""],
  ["empty inline string", '<c r="C2" t="inlineStr"><is><t/></is></c>', ""],
  ["empty shared string", '<c r="C2" t="s"><v>0</v></c>', ""],
  ["text", '<c r="C2" t="inlineStr"><is><t>Tail</t></is></c>', ",,Tail"],
  ["zero", '<c r="C2"><v>0</v></c>', ",,0"],
  ["empty formula result", '<c r="C2" t="str"><f>""</f><v/></c>', ",,"],
  ["uncached empty formula", '<c r="C2" t="str"><f>""</f></c>', ",,"],
]) it(`${route} uses XLSX content extent for ${name}`, async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const bytes = createStoredZipArchive({
    ...Object.fromEntries(Object.entries(xlsxMetadata("Munka1")).map(([path, xml]) => [path, encode(xml)])),
    "xl/sharedStrings.xml": encode('<sst><si><t/></si></sst>'),
    "xl/worksheets/sheet1.xml": encode(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:C2"/><sheetData><row r="1" spans="1:3"><c r="A1" t="inlineStr"><is><t>formula</t></is></c></row><row r="2" spans="1:3"><c r="A2" t="str"><f>A1</f><v>formula</v></c>${cell}</row></sheetData></worksheet>`)
  });
  const args = ["--headless", "--convert-to", "csv", "/extent.xlsx"];
  const files = new Map([["/extent.xlsx", bytes]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/extent.xlsx", bytes);
  const streams = { stdout: { async write() {} }, stderr: { async write() {} } };
  const result = await (route === "command" ? createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
    signal: new AbortController().signal, stdin: toByteSource(""), ...streams
  }) : route === "file" ? runSofficeFileCli(args, { filesystem:fs, ...streams })
    : (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files));
  assert.equal(result.exitCode, 0);
  const output = route === "file" || route === "command" ? await readFuseFile(fs, "/extent.csv") : files.get("/extent.csv");
  assert.equal(new TextDecoder().decode(output), `formula${tail ? ",," : ""}\nformula${tail}\n`);
});
