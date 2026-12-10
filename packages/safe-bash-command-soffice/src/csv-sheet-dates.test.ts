import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

for (const explicit of [false, true]) for (const date1904 of [false, true]) for (const shown of [false, true]) {
  for (const selector of [1, 2, -1]) for (const route of ["command", "async", "sync"]) {
    it(`preserves selected-sheet date centuries (${route}, explicit=${explicit}, sheet=${selector}, shown=${shown}, 1904=${date1904})`, async () => {
      const values = [45306, 8781, 45306.5, 8781.5, 45306, 45306.5, 45306];
      const styles = [0, 0, 1, 1, 2, 3, 4];
      const sheet = `<worksheet xmlns="${ns}"><sheetData>${values.map((value, i) => `<row r="${i + 1}"><c r="A${i + 1}" s="${styles[i]}"><v>${value - (date1904 ? 1462 : 0)}</v></c></row>`).join("")}</sheetData></worksheet>`;
      const bytes = createStoredZipArchive(Object.fromEntries(Object.entries({
        ...xlsxMetadata("First"),
        "xl/workbook.xml": `<workbook xmlns="${ns}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr date1904="${date1904 ? 1 : 0}"/><sheets><sheet name="First" sheetId="1" r:id="first"/><sheet name="Second" sheetId="2" r:id="second"/></sheets></workbook>`,
        "xl/_rels/workbook.xml.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="first" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="second" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
        "xl/styles.xml": `<styleSheet xmlns="${ns}"><numFmts>${explicit ? '<numFmt numFmtId="14" formatCode="m/d/yy"/><numFmt numFmtId="22" formatCode="yyyy-mm-dd hh:mm"/>' : ""}<numFmt numFmtId="164" formatCode="m/d/yy"/><numFmt numFmtId="165" formatCode="m/d/yy h:mm"/><numFmt numFmtId="166" formatCode="yyyy-mm-dd"/></numFmts><cellXfs>${[14, 22, 164, 165, 166].map(id => `<xf numFmtId="${id}"/>`).join("")}</cellXfs></styleSheet>`,
        "xl/worksheets/sheet1.xml": sheet,
        "xl/worksheets/sheet2.xml": sheet
      }).map(([path, xml]) => [path, encode(xml)])));
      const args = ["--headless", "--convert-to", `csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,${shown},false,false,${selector}`, "/dates.xlsx"];
      const saved = encode("preserved destination");
      const files = new Map([["/dates.xlsx", bytes], ["/dates-First.csv", saved], ["/dates-Second.csv", saved]]);
      if (route === "sync") {
        assert.equal(runSofficeCliSync(args, files).exitCode, 1);
        assert.deepEqual(files.get("/dates-First.csv"), saved);
        assert.deepEqual(files.get("/dates-Second.csv"), saved);
      } else {
        if (route === "command") {
          const fs = createMemoryFuseFileSystem();
          for (const [path, data] of files) await writeFuseFile(fs, path, data);
          let stderr = "";
          const result = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
            ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
            stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
          assert.equal(result.exitCode, 0, stderr);
          for (const path of files.keys()) files.set(path, await readFuseFile(fs, path));
        } else {
          const result = await runSofficeCli(args, files);
          assert.equal(result.exitCode, 0, result.stderr);
        }
        const expected = shown
          ? explicit ? "1/15/24\n1/15/24\n2024-01-15 12:00\n1924-01-15 12:00\n1/15/24\n1/15/24 12:00\n2024-01-15\n" : "1/15/2024\n1/15/1924\n1/15/2024 12:00\n1/15/1924 12:00\n1/15/24\n1/15/24 12:00\n2024-01-15\n"
          : explicit ? "01/15/2024\n01/15/1924\n2024-01-15 12:00:00\n1924-01-15 12:00:00\n01/15/2024\n01/15/2024 12:00:00\n2024-01-15\n" : "01/15/2024\n01/15/1924\n01/15/2024 12:00:00\n01/15/1924 12:00:00\n01/15/2024\n01/15/2024 12:00:00\n2024-01-15\n";
        for (const [number, name] of [[1, "First"], [2, "Second"]] as const)
          assert.deepEqual(files.get(`/dates-${name}.csv`), selector === -1 || selector === number ? encode(expected.split("\n").map(line => line.includes(" ") ? `"${line}"` : line).join("\n")) : saved);
      }
      assert.deepEqual(files.get("/dates.xlsx"), bytes);
    });
  }
}

for (const [id, code, displayed, standard] of [
  [14, "m/d/yy", "1/1/90", "01/01/1990"],
  [14, "yyyy-mm-dd", "1990-01-01", "1990-01-01"],
  [14, "0.00", "32874.00", "32874"],
  [22, "yyyy-mm-dd hh:mm", "1990-01-01 00:00", "1990-01-01 00:00:00"]
] as const) for (const selector of [undefined, 1, -1]) for (const shown of [true, false]) {
  it(`honors explicit ${id}=${code} with formulas and blank rows (sheet=${selector}, shown=${shown})`, async () => {
    const bytes = createStoredZipArchive(Object.fromEntries(Object.entries({
      ...xlsxMetadata("First"),
      "xl/styles.xml": `<styleSheet xmlns="${ns}"><numFmts><numFmt numFmtId="${id}" formatCode="${code}"/></numFmts><cellXfs><xf numFmtId="${id}"/></cellXfs></styleSheet>`,
      "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}"><sheetData><row r="1"><c r="A1"><v>32874</v></c></row><row r="3"><c r="A3"><f>A1</f><v>32874</v></c></row></sheetData></worksheet>`
    }).map(([path, xml]) => [path, encode(xml)])));
    const files = new Map([["/dates.xlsx", bytes]]);
    const result = await runSofficeCli(["--headless", "--convert-to", `csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,${shown},false,false${selector === undefined ? "" : `,${selector}`}`, "/dates.xlsx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const value = shown ? displayed : standard;
    const field = selector !== undefined && value.includes(" ") ? `"${value}"` : value;
    assert.equal(new TextDecoder().decode(files.get(selector === undefined ? "/dates.csv" : "/dates-First.csv")), `${field}\n\n${field}\n`);
    assert.deepEqual(files.get("/dates.xlsx"), bytes);
  });
}
