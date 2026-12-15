import assert from "node:assert/strict";
import test from "node:test";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { ssconvertCommands } from "../../src/lazy-optional.js";
import { xlsxFormat } from "../../src/commands/ssconvert/formats/xlsx.js";

for (const { update, values, formulas } of [
  { update: "B2==9", values: ["5", undefined, undefined, "9", "14", "2", "9"], formulas: [undefined, undefined, undefined, "9"] },
  { update: "A1:B2==ROW()+COLUMN()", values: ["2", "3", "3", "4", "12", "4", "4"], formulas: Array(4).fill("ROW()+COLUMN()") }
]) test(`published ssconvert preserves merged formulas through shell --set ${update}`, async t => {
  const ss = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const pkg = "http://schemas.openxmlformats.org/package/2006/relationships";
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "_rels/.rels": `<Relationships xmlns="${pkg}"><Relationship Id="w" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${ss}" xmlns:r="${rel}"><sheets><sheet name="Sheet1" sheetId="1" r:id="s"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${pkg}"><Relationship Id="s" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ss}"><sheetData><row r="1"><c r="A1"><v>5</v></c>` +
      '<c r="C1"><f>SUM(A1:B2)</f></c><c r="D1"><f>COUNTA(A1:B2)</f></c><c r="E1"><f>SUM(B2)</f></c></row>' +
      '</sheetData><mergeCells count="1"><mergeCell ref="A1:B2"/></mergeCells></worksheet>'
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ssconvertCommands({ formats: [xlsxFormat] }));
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/input.xlsx", input);
  const result = await shell.exec(`ssconvert --recalc --set '${update}' /input.xlsx /output.xlsx`);
  assert.equal(result.exitCode, 0, result.stderr);
  const xml = readZipArchiveEntries(await readFuseFile(fs, "/output.xlsx")).get("xl/worksheets/sheet1.xml")!;
  const sheet = parseXml(new TextDecoder().decode(xml));
  const cells = new Map(sheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row =>
    row.children.map(cell => [cell.attributes.find(attribute => attribute.localName === "r")!.value, cell] as const)));
  assert.deepEqual(["A1", "B1", "A2", "B2", "C1", "D1", "E1"].map(address => cells.get(address)?.children.find(node => node.localName === "v")?.text), values);
  assert.deepEqual(["A1", "B1", "A2", "B2"].map(address => cells.get(address)?.children.find(node => node.localName === "f")?.text), formulas);
  const merges = sheet.children.find(node => node.localName === "mergeCells")!.children;
  assert.deepEqual(merges.map(merge => merge.attributes.find(attribute => attribute.localName === "ref")!.value), ["A1:B2"]);
  assert.deepEqual(await readFuseFile(fs, "/input.xlsx"), input);
});
