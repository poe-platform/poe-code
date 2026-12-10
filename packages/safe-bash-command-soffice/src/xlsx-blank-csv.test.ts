import { xlsxMetadata } from "./xlsx-parts.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import * as XLSX from "@e965/xlsx";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

for (const route of ["command", "async", "sync"]) {
  for (const selector of [undefined, 1, 2, -1]) for (const shown of [false, true]) {
    if (route === "sync" && selector !== undefined) continue;
    it(`${route} preserves styled blanks and real zeros, sheet=${selector}, shown=${shown}`, async () => {
      const xml = '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Categories</t></is></c><c r="B1" s="1"/><c r="C1" s="1"><v>0</v></c><c r="D1" s="0"/><c r="E1" t="inlineStr" s="1"><is><t></t></is></c><c r="G1" t="inlineStr"><is><t>End</t></is></c></row></sheetData></worksheet>';
      const bytes = createStoredZipArchive(Object.fromEntries(Object.entries({
        ...xlsxMetadata("Flags"),
        "xl/workbook.xml": '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Flags" sheetId="1" r:id="s1"/><sheet name="Tests" sheetId="2" r:id="s2"/></sheets></workbook>',
        "xl/_rels/workbook.xml.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Id="s1" Target="worksheets/sheet1.xml"/><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Id="s2" Target="worksheets/sheet2.xml"/><Relationship Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Id="styles" Target="styles.xml"/></Relationships>',
        "xl/styles.xml": '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="49"/></cellXfs></styleSheet>',
        "xl/worksheets/sheet1.xml": xml,
        "xl/worksheets/sheet2.xml": xml
      }).map(([path, value]) => [path, new TextEncoder().encode(value)])));
      const files = new Map([["/input.xlsx", bytes]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.xlsx", bytes);
      await mkdirFusePath(fs, "/out");
      const spec = selector === undefined && !shown ? "csv" : `csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,${shown},false,false,${selector ?? 0}`;
      const args = ["--headless", "--convert-to", spec, "--outdir", "/out", "/input.xlsx"];
      let stderr = "";
      const result = route === "command" ? await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }) : await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.equal("stderr" in result ? result.stderr : stderr, "");
      const names = selector === -1 ? ["input-Flags.csv", "input-Tests.csv"] : selector === 1 ? ["input-Flags.csv"] : selector === 2 ? ["input-Tests.csv"] : ["input.csv"];
      for (const name of names) {
        const output = route === "command" ? await readFuseFile(fs, `/out/${name}`) : files.get(`/out/${name}`)!;
        const book = XLSX.read(output, { type: "array", raw: true });
        assert.deepEqual(XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]!]!, { header: 1, defval: "" }), [["Categories", "", "0", "", "", "", "End"]]);
      }
    });
  }
}
