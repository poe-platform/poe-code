import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { writeBiffStream } from "@poe-code/spreadsheet-format-xls/biff-write";
import { writeCfb } from "@poe-code/spreadsheet-format-xls/biff-write-binary";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli, readZipArchiveEntries } from "./index.js";

const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };

for (const variant of ["TODAY", "NOW", "fixed", "invalid"] as const) {
  test(`XLS clock and dependent dates survive export (${variant})`, async t => {
    t.mock.method(Date, "now", () => Date.UTC(2026, 11, 2, 12));
    const formula = variant === "fixed" || variant === "invalid" ? "41988" : `${variant}()`;
    const workbook = await writeBiffStream({ sheets: [
      { id: "expenses", name: "EXPENSES", cells: [
        { row: 5, column: 8, formula: `=${formula}`, value: { kind: "number", value: 41988 } }
      ] },
      { id: "dependent", name: "EmailXpenC", cells: [
        { row: 5, column: 3, formula: "=EXPENSES!I6", value: { kind: "number", value: 41988 } }
      ] }
    ] }, 8, false, context);
    const bytes = writeCfb(new Map([["Workbook", workbook]]), context);
    const input = variant === "invalid" ? bytes.subarray(0, 512) : bytes;
    const before = input.slice(), saved = new TextEncoder().encode("existing output");
    let reference: Uint8Array | undefined;
    for (const route of ["map", "command", "file"]) {
      const files = new Map([["/input.xls", input], ["/out/input.xlsx", saved]]);
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.xls", input);
      await mkdirFusePath(fs, "/out");
      await writeFuseFile(fs, "/out/input.xlsx", saved);
      let stderr = "";
      const args = ["--headless", "--convert-to", "xlsx", "--outdir", "/out", "/input.xls"];
      const io = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
      const result = route === "map" ? await runSofficeCli(args, files) : route === "file"
        ? await runSofficeFileCli(args, { filesystem:fs, ...io })
        : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(args), signal: context.signal, stdin: toByteSource(""), ...io });
      assert.equal(result.exitCode, variant === "invalid" ? 1 : 0, "stderr" in result ? result.stderr : stderr);
      assert.deepEqual(input, before);
      assert.deepEqual(route === "map" ? files.get("/input.xls") : await readFuseFile(fs, "/input.xls"), before);
      const output = route === "map" ? files.get("/out/input.xlsx")! : await readFuseFile(fs, "/out/input.xlsx");
      if (variant === "invalid") { assert.deepEqual(output, saved); continue; }
      if (reference) assert.deepEqual(output, reference);
      reference = output;
      const entries = readZipArchiveEntries(output);
      for (const [sheet, address] of [[1, "I6"], [2, "D6"]] as const) {
        const xml = parseXml(new TextDecoder().decode(entries.get(`xl/worksheets/sheet${sheet}.xml`)));
        const cell = xml.children.find(n => n.localName === "sheetData")!.children.flatMap(n => n.children)
          .find(n => n.attributes.some(a => a.localName === "r" && a.value === address))!;
        assert.equal(cell.children.find(n => n.localName === "v")!.text, String(variant === "fixed" ? 41988 : variant === "NOW" ? 46358.5 : 46358), `${route} ${address}`);
        const formula = cell.children.find(n => n.localName === "f")!.text;
        if (sheet === 1) assert.equal(formula, variant === "fixed" ? "41988" : `${variant}()`);
        else assert.ok(formula.includes("I6"), formula);
      }
    }
  });
}

for (const selector of ["", ":Text - txt - csv (StarCalc):44,34,76,1,,,,,false,,,-1"]) {
  test(`uncached spreadsheet time formulas use a coherent clock (CSV ${selector ? "all sheets" : "default"})`, async t => {
    let calls = 0;
    t.mock.method(Date, "now", () => Date.UTC(2026, 11, 2, 12) + calls++ * 86400000);
    const source = createStoredZipArchive({ "content.xml": new TextEncoder().encode(`<office:document-content
      xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
      xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0"
      xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2">
      <office:automatic-styles><number:number-style style:name="N1"><number:number number:min-integer-digits="1" number:decimal-places="1"/></number:number-style>
      <style:style style:name="Numeric" style:family="table-cell" style:data-style-name="N1"/></office:automatic-styles>
      <office:body><office:spreadsheet><table:table table:name="Dates"><table:table-row>
      <table:table-cell table:style-name="Numeric" table:formula="of:=TODAY()"/><table:table-cell table:style-name="Numeric" table:formula="of:=NOW()"/>
      <table:table-cell table:style-name="Numeric" table:formula="of:=[.B1]-[.A1]"/>
      </table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`) });
    const files = new Map([["/dates.ods", source]]);
    const result = await runSofficeCli(["--convert-to", `csv${selector}`, "/dates.ods"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const [date, now, difference] = new TextDecoder().decode(files.get(selector ? "/dates-Dates.csv" : "/dates.csv")).trim().split(",");
    // Numeric cell styles keep this clock guard independent of automatic date formatting.
    const serial = Number(date);
    assert.ok(Number.isInteger(serial) && serial >= 46358 && serial < 46358 + calls);
    assert.equal(Number(now), serial + 0.5);
    assert.equal(difference, "0.5");
    assert.ok(calls > 0);
  });
}
