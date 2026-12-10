import assert from "node:assert/strict";
import { it } from "node:test";
import { createEngine } from "@poe-code/spreadsheet-engine";
import { xlsxFormat } from "@poe-code/spreadsheet-format-xlsx";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { readZipArchiveEntries, createSofficeCommand, createStoredZipArchive, runSofficeCli } from "./index.js";

const strings = ["true", "true", "false", "true", "00123", "=1+1"];
function fixture(formulas: boolean): Uint8Array {
  return createStoredZipArchive({ "content.xml": new TextEncoder().encode(`<office:document-content
    xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
    xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"
    xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0" xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2">
    <office:automatic-styles>
      <number:text-style style:name="Text"><number:text-content/></number:text-style>
      <number:number-style style:name="Decimal"><number:number number:decimal-places="2" number:min-integer-digits="1"/></number:number-style>
      <number:boolean-style style:name="Logical"><number:boolean/></number:boolean-style>
      <style:style style:name="Default" style:family="table-cell"/>
      ${["Text", "Decimal", "Logical"].map(name => `<style:style style:name="${name}" style:family="table-cell" style:parent-style-name="Default" style:data-style-name="${name}"/>`).join("")}
    </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Data">
      <table:table-column table:default-cell-style-name="Text"/>
      ${[undefined, "Decimal", "Default", "Logical"].flatMap(style => [true, false].map(value => `<table:table-row><table:table-cell
        ${style ? `table:style-name="${style}"` : ""} office:value-type="boolean" office:boolean-value="${value}"><text:p>${String(value).toUpperCase()}</text:p>
      </table:table-cell></table:table-row>`)).join("")}
      ${strings.map(value => `<table:table-row><table:table-cell office:value-type="string"><text:p>${value}</text:p></table:table-cell></table:table-row>`).join("")}
      ${formulas ? '<table:table-row><table:table-cell table:formula="of:=1+1" office:value-type="float" office:value="2"/></table:table-row>' : ""}
    </table:table></office:spreadsheet></office:body></office:document-content>`) });
}

function pdfRows(bytes: Uint8Array): string[] {
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  const rows = new Map<number, string>();
  for (const glyph of pdf.getPage(0).evaluateDisplayList().glyphs)
    rows.set(glyph.baselineY, (rows.get(glyph.baselineY) ?? "") + glyph.unicode);
  return [...rows].sort(([a], [b]) => b - a).map(([, text]) => text);
}

for (const formulas of [false, true]) for (const format of ["csv", "pdf", "xlsx"]) {
  it(`honors Calc ODS boolean formats in ${format} (${formulas ? "workbook" : "retained cells"})`, async () => {
    const input = fixture(formulas), expectedCsv = ["1", "0", "1", "0", "TRUE", "FALSE", "TRUE", "FALSE", ...strings, ...(formulas ? ["2"] : [])];
    const expectedPdf = [...expectedCsv]; expectedPdf.splice(2, 2, "1.00", "0.00");
    let reference: Uint8Array | undefined;
    for (const route of ["buffered", "command"]) {
      const files = new Map([["/input.ods", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.ods", input);
      const args = ["--convert-to", format, "--outdir", "/out", "/input.ods"];
      let stderr = "";
      const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.equal("stderr" in result ? result.stderr : stderr, "");
      const output = route === "buffered" ? files.get(`/out/input.${format}`)! : await readFuseFile(fs, `/out/input.${format}`);
      if (reference) assert.deepEqual(format === "xlsx" ? readZipArchiveEntries(output) : output,
          format === "xlsx" ? readZipArchiveEntries(reference) : reference);
      reference = output;
      assert.deepEqual(await readFuseFile(fs, "/input.ods"), input);
      if (format === "csv") assert.equal(new TextDecoder().decode(output), expectedCsv.join("\n") + "\n");
      else if (format === "pdf") {
        assert.deepEqual(pdfRows(output), expectedPdf);
      } else {
        const engine = createEngine({ formats: [xlsxFormat] });
        try {
          const book = await engine.readWorkbook({ kind: "stream", filename: "input.xlsx", source: [output] }, {}, { signal: new AbortController().signal });
          assert.deepEqual(book.sheets.map(sheet => sheet.name), ["Data"]);
          const cells = book.sheets[0]!.cells;
          assert.deepEqual(cells.slice(0, 8).map(cell => [cell.row, cell.column, { ...cell.value }, cell.format ?? "General"]),
            ["@", "0.00", "General", "General"].flatMap((pattern, index) => [true, false].map((value, offset) =>
              [index * 2 + offset, 0, index < 2 ? { kind: "number", value: value ? 1 : 0 } : { kind: "boolean", value }, pattern])));
          assert.deepEqual(cells.slice(8, 14).map(cell => [{ ...cell.value }, cell.formula]), strings.map(value => [{ kind: "string", value }, undefined]));
        } finally { await engine.dispose(); }
        // Reopening the saved XLSX must keep the same numeric/logical presentation.
        const reopened = new Map([["/saved.xlsx", output]]);
        for (const target of ["csv", "pdf"]) {
          const result = await runSofficeCli(["--convert-to", target, "/saved.xlsx"], reopened);
          assert.equal(result.exitCode, 0, result.stderr);
          if (target === "csv") assert.equal(new TextDecoder().decode(reopened.get("/saved.csv")), expectedCsv.join("\n") + "\n");
          else assert.deepEqual(pdfRows(reopened.get("/saved.pdf")!), expectedPdf);
        }
      }
    }
  });
}
