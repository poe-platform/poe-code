import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createStoredZipArchive, readZipArchiveEntries, createSofficeCommand, runSofficeCli } from "./index.js";

for (const [formula, expected] of [
  ["COM.MICROSOFT.SORT([.A1:.A4])", [3, 4, 4, 8]],
  ["COM.MICROSOFT.SORT([.A1:.A4];1;1)", [3, 4, 4, 8]],
  ["COM.MICROSOFT.SORT([.A1:.A4];1;-1)", [8, 4, 4, 3]],
  ["ORG.GNUMERIC.SORT([.A1:.A4])", [8, 4, 4, 3]],
  ["ORG.GNUMERIC.SORT([.A1:.A4];1)", [3, 4, 4, 8]]
] as const) for (const route of ["async", "command"]) for (const cached of [false, true]) {
  it(`keeps ODS sort semantics through conversion: ${formula} (${route}, cached=${cached})`, async () => {
    const input = createStoredZipArchive({ "content.xml": new TextEncoder().encode(`<office:document-content
      xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0">
      <office:body><office:spreadsheet><table:table table:name="Data">
      ${[4, 8, 4, 3].map((value, index) => `<table:table-row><table:table-cell office:value-type="float" office:value="${value}"/>
      <table:table-cell ${index === 0 ? `table:formula="of:=${formula}" table:number-matrix-columns-spanned="1" table:number-matrix-rows-spanned="4" ${cached ? `office:value-type="float" office:value="${expected[0]}"` : ""}` : `office:value-type="float" office:value="${cached ? expected[index] : 0}"`}/></table:table-row>`).join("")}
      </table:table></office:spreadsheet></office:body></office:document-content>`) });
    for (const format of ["csv", "pdf", "html", "xlsx"]) {
      const files = new Map([["/input.ods", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.ods", input);
      const args = ["--headless", "--convert-to", format, "/input.ods"];
      const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "");
      const output = route === "async" ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
      if (format === "csv") assert.equal(new TextDecoder().decode(output), [4, 8, 4, 3].map((v, i) => `${v},${expected[i]}\n`).join(""));
      else if (format === "pdf") {
        const rows = new Map<number, string>();
        for (const glyph of PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs)
          rows.set(glyph.baselineY, (rows.get(glyph.baselineY) ?? "") + glyph.unicode);
        assert.deepEqual([...rows].sort(([a], [b]) => b - a).map(([, text]) => text), [4, 8, 4, 3].map((v, i) => `${v}${expected[i]}`));
      } else if (format === "html") {
        const html = new TextDecoder().decode(output);
        const values = html.split("</td>").slice(0, -1).map(cell => cell.slice(cell.lastIndexOf(">") + 1));
        assert.deepEqual(values, [4, 8, 4, 3].flatMap((v, i) => [String(v), String(expected[i])]));
      } else {
        const xml = new TextDecoder().decode(readZipArchiveEntries(output).get("xl/worksheets/sheet1.xml"));
        if (formula.startsWith("COM.MICROSOFT.")) assert.ok(xml.includes("_xlfn._xlws.SORT(A1:A4"), xml);
        assert.ok(xml.includes('ref="B1:B4"'), xml);
        for (const [i, value] of expected.entries()) {
          const cell = xml.split(`r="B${i + 1}"`)[1]!.split("</c>")[0]!;
          assert.ok(cell.includes(`<v>${value}</v>`), cell);
        }
      }
    }
  });
}
