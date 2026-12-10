import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync } from "./index.js";

// LibreOffice ODS export of Apache POI's test-data/spreadsheet/1904DateWindowing.xls
// (Apache-2.0), revision 52401ba0d834014c098a60873f24022ee401df3f.
// Controls add C1 = (C1+1)/2, cached as zero, and explicit iteration settings.
// Repeated empty rows and columns are shortened to keep these regressions fast.
const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;

for (const [fixture, enabled, maximum, tolerance, circular] of [
  ["date-windowing-1904", false, 100, 0.001, false],
  ["iteration-absent", false, 100, 0.001, true],
  ["iteration-disabled", false, 17, 0.002, true],
  ["iteration-enabled", true, 17, 0.002, true]
] as const) it(`preserves ODS calculation settings and dates: ${fixture}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/${fixture}.ods`, import.meta.url)));
  const before = input.slice(), sentinel = new TextEncoder().encode("destination-old");
  const args = ["--headless", "--convert-to", "xlsx", "--outdir", "/out", "/input.ods"];
  let reference: Uint8Array | undefined;
  for (const route of ["async", "command", "sync"]) {
    const files = new Map([["/input.ods", input], ["/out/input.xlsx", sentinel]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.ods", input);
    await mkdirFusePath(fs, "/out");
    await writeFuseFile(fs, "/out/input.xlsx", sentinel);
    let stderr = "";
    const result = await (route === "command" ? createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }) : (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files));
    const output = route === "command" ? await readFuseFile(fs, "/out/input.xlsx") : files.get("/out/input.xlsx")!;
    assert.deepEqual(route === "command" ? await readFuseFile(fs, "/input.ods") : files.get("/input.ods"), before);
    if (route === "sync") {
      assert.notEqual(result.exitCode, 0);
      assert.ok("stderr" in result && result.stderr.includes("requires the asynchronous runSofficeCli API"));
      assert.deepEqual(output, sentinel);
      continue;
    }
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    if (reference) assert.deepEqual(readZipArchiveEntries(output), readZipArchiveEntries(reference));
    reference = output;
    const parts = readZipArchiveEntries(output);
    const workbook = parseXml(new TextDecoder().decode(parts.get("xl/workbook.xml")!));
    const calc = workbook.children.find(node => node.localName === "calcPr")!;
    assert.equal(attribute(calc, "iterate"), enabled ? "1" : "0");
    assert.equal(attribute(calc, "iterateCount"), String(maximum));
    assert.equal(attribute(calc, "iterateDelta"), String(tolerance));
    assert.equal(attribute(workbook.children.find(node => node.localName === "workbookPr")!, "date1904"), "1");
    assert.deepEqual(workbook.children.find(node => node.localName === "sheets")!.children.map(sheet => attribute(sheet, "name")),
      ["Sheet1", "Sheet2", "Sheet3"]);
    const sheet = parseXml(new TextDecoder().decode(parts.get("xl/worksheets/sheet1.xml")!));
    const cells = sheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
    for (const address of ["A1", "B1"]) {
      assert.equal(cells.find(cell => attribute(cell, "r") === address)!.children.find(node => node.localName === "v")!.text, "35064");
    }
    const circle = cells.find(cell => attribute(cell, "r") === "C1");
    assert.equal(circle?.children.find(node => node.localName === "f")?.text, circular ? "(C1+1)/2" : undefined);
    assert.equal(circle?.children.find(node => node.localName === "v")?.text, circular ? "0" : undefined);
  }
});
