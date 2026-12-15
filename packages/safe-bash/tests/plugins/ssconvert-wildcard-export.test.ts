import assert from "node:assert/strict";
import test from "node:test";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { ssconvertCommands } from "../../src/lazy-optional.js";
import { xlsxFormat } from "../../src/commands/ssconvert/formats/xlsx.js";
import { odsFormat } from "../../src/commands/ssconvert/formats/ods.js";

test("published ssconvert preserves XLSX wildcard settings through the shell", async t => {
  const ss = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const pkg = "http://schemas.openxmlformats.org/package/2006/relationships";
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "_rels/.rels": `<Relationships xmlns="${pkg}"><Relationship Id="w" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `<workbook xmlns="${ss}" xmlns:r="${rel}"><sheets><sheet name="Data" sheetId="1" r:id="s"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${pkg}"><Relationship Id="s" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ss}"><sheetData>` +
      '<row r="1"><c r="A1" t="inlineStr"><is><t>a*</t></is></c><c r="B1"><f>COUNTIF(A1:A2,"a~*")</f></c></row>' +
      '<row r="2"><c r="A2" t="inlineStr"><is><t>alpha</t></is></c></row></sheetData></worksheet>'
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", input);
  const shell = new Shell({ fs }).use(ssconvertCommands({ formats: [xlsxFormat, odsFormat] }));
  t.after(() => shell.dispose());
  const result = await shell.exec("ssconvert --recalc /input.xlsx /output.ods");
  assert.equal(result.exitCode, 0, result.stderr);
  const xml = new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/output.ods")).get("content.xml"));
  assert.ok(xml.includes('table:use-wildcards="true"'));
  assert.ok(xml.includes('table:use-regular-expressions="false"'));
  assert.ok(xml.includes('office:value="1"'));
  assert.deepEqual(await readFuseFile(fs, "/input.xlsx"), input);
});
