import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

for (const route of ["command", "async", "sync"]) for (const cached of [false, true]) {
  for (const middle of [22, 220]) it(`evaluates 3D ranges in workbook order (${route}, cached=${cached}, middle=${middle})`, async () => {
    const encode = (xml: string) => new TextEncoder().encode(xml);
    const sum = 11 + middle + 33;
    const values = [sum, 3, sum + 44, (sum + 44) / 4, Math.max(middle, 44), 3, 4];
    const formulas = ["SUM(Sheet1:Sheet3!A1)", "COUNTA(Sheet1:Sheet3!C1)", "SUM(Sheet1:Sheet3!A1:B2)",
      "AVERAGE(Sheet1:Sheet3!A1:B2)", "MAX(Sheet1:Sheet3!A$1:B$2)", "COUNT(Sheet1:Sheet3!A$1)", "COUNT(Sheet1:Sheet3!$A$1:$B$2)"];
    const paths = ["xl/worksheets/sheet1.xml", "xl/worksheets/a-middle.xml", "xl/worksheets/m-last.xml"];
    const sheets = [11, middle, 33].map((value, index) => encode(`<worksheet><sheetData>
      <row r="1"><c r="A1"><v>${value}</v></c>${index === 1 ? '<c r="B1"><v>44</v></c>' : ''}<c r="C1" t="inlineStr"><is><t>text</t></is></c></row>
      ${index === 0 ? `<row r="3">${formulas.map((formula, i) => `<c r="${String.fromCharCode(65 + i)}3"><f>${formula}</f>${cached ? `<v>${values[i]}</v>` : ''}</c>`).join('')}</row>` : ''}
    </sheetData></worksheet>`));
    for (const order of [[1, 2, 0], [0, 1, 2], [2, 0, 1]]) {
      const bytes = createStoredZipArchive({
        "xl/workbook.xml": encode('<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="9" r:id="summary"/><sheet name="Sheet2" sheetId="2" r:id="middle"/><sheet name="Sheet3" sheetId="7" r:id="last"/></sheets></workbook>'),
        "xl/_rels/workbook.xml.rels": encode('<Relationships><Relationship Id="last" Target="worksheets/m-last.xml"/><Relationship Id="summary" Target="/xl/worksheets/sheet1.xml"/><Relationship Id="middle" Target="worksheets/a-middle.xml"/></Relationships>'),
        ...Object.fromEntries(order.map(index => [paths[index]!, sheets[index]!]))
      });
      const args = ["--headless", "--convert-to", "csv", "/input.xlsx"];
      const fs = createMemoryFuseFileSystem(), files = new Map([["/input.xlsx", bytes]]);
      await writeFuseFile(fs, "/input.xlsx", bytes);
      let stderr = "";
      const result = await (route === "command" ? createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }) : (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files));
      assert.equal(result.exitCode, 0);
      assert.equal("stderr" in result ? result.stderr : stderr, "");
      const output = route === "command" ? await readFuseFile(fs, "/input.csv") : files.get("/input.csv")!;
      assert.equal(new TextDecoder().decode(output), `11,,text,,,,\n,,,,,,\n${values.join(',')}\n`, `ZIP order: ${order}`);
    }
  });
}
