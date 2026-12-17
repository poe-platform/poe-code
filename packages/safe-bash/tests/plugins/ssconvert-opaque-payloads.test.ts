import assert from "node:assert/strict";
import test from "node:test";
import { createStoredZipArchive } from "@poe-code/office-package/zip-sync";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { ssconvertCommands } from "../../src/lazy-optional.js";
import { xlsxFormat } from "../../src/commands/ssconvert/formats/xlsx.js";
import { csvFormat } from "../../src/commands/ssconvert/formats/csv.js";

for (const feature of ["ordinary", "oleObject", "xmlMaps", "powerPivotData"]) {
  test(`ssconvert extracts cells with ${feature} through the shell`, async t => {
    const ss = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    const pkg = "http://schemas.openxmlformats.org/package/2006/relationships";
    const attachment = `<Relationship Id="extra" Type="${rel}/${feature}" Target="https://example.invalid/payload" TargetMode="External"/>`;
    const input = createStoredZipArchive(Object.fromEntries(Object.entries({
      "_rels/.rels": `<Relationships xmlns="${pkg}"><Relationship Id="w" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      "xl/workbook.xml": `<workbook xmlns="${ss}" xmlns:r="${rel}"><sheets><sheet name="Data" sheetId="1" r:id="s"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships xmlns="${pkg}"><Relationship Id="s" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/>${["xmlMaps", "powerPivotData"].includes(feature) ? attachment : ""}</Relationships>`,
      "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ss}"><sheetData><row r="1"><c r="A1"><v>42</v></c></row></sheetData></worksheet>`,
      "xl/worksheets/_rels/sheet1.xml.rels": `<Relationships xmlns="${pkg}">${feature === "oleObject" ? attachment : ""}</Relationships>`
    }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xlsx", input);
    const shell = new Shell({ fs }).use(ssconvertCommands({ formats: [xlsxFormat, csvFormat] }));
    t.after(() => shell.dispose());
    const result = await shell.exec("ssconvert /input.xlsx /output.csv");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output.csv")), "42\n");
    assert.deepEqual(await readFuseFile(fs, "/input.xlsx"), input);
    if (feature !== "ordinary") assert.ok(result.stderr.includes("conversion would lose"), result.stderr);
  });
}
