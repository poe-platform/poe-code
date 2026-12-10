import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

for (const route of ["command", "async", "sync", "retained"]) {
  for (const layout of ["original", "reordered", "remapped", "arbitrary", "relocated"]) {
    for (const reverse of [false, true]) it(`${route} exports the first workbook tab (${layout}, reverse ZIP: ${reverse})`, async () => {
      const first = layout === "arbitrary" ? "worksheets/custom-name.xml" : layout === "remapped" ? "worksheets/sheet2.xml" : "worksheets/sheet1.xml";
      const second = layout === "relocated" ? "../custom/data.xml" : layout === "arbitrary" ? "worksheets/another-name.xml" : layout === "remapped" ? "worksheets/sheet1.xml" : "worksheets/sheet2.xml";
      const sheets = ['<sheet name="Flags" sheetId="9" r:id="flags"/>', '<sheet name="Tests" sheetId="2" r:id="tests"/>'];
      if (layout !== "original") sheets.reverse();
      const entries = Object.entries({
        [`xl/${first}`]: '<worksheet><sheetData><row><c t="inlineStr"><is><t>Flags</t></is></c></row></sheetData></worksheet>',
        [layout === "relocated" ? "custom/data.xml" : `xl/${second}`]: '<worksheet><sheetData><row r="1"><c r="B1" t="inlineStr"><is><t>Tests</t></is></c></row><row r="3"><c r="A3"><f>2+3</f><v>50</v></c><c r="C3"><f>3+4</f></c></row></sheetData></worksheet>',
        "xl/workbook.xml": `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.join("")}</sheets></workbook>`,
        "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="flags" Target="${first}"/><Relationship Id="tests" Target="/xl/${second}"/></Relationships>`
      });
      if (reverse) entries.reverse();
      const bytes = createStoredZipArchive(Object.fromEntries(entries.map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
      const fs = createMemoryFuseFileSystem(), files = new Map([["/input.xlsx", bytes]]);
      await writeFuseFile(fs, "/input.xlsx", bytes);
      await mkdirFusePath(fs, "/out");
      const args = ["--headless", "--convert-to", "csv", "--outdir", "/out", "/input.xlsx"];
      let stderr = "";
      const sinks = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
      const result = await (route === "command" ? createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
      }) : route === "retained" ? runSofficeFileCli(args, { filesystem:fs, ...sinks }) : (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files));
      assert.equal(result.exitCode, 0);
      assert.equal("stderr" in result ? result.stderr : stderr, "");
      const output = route === "command" || route === "retained" ? await readFuseFile(fs, "/out/input.csv") : files.get("/out/input.csv");
      assert.equal(new TextDecoder().decode(output), layout === "original" ? "Flags\n" : ",Tests,\n,,\n50,,7\n");
    });
  }
}
