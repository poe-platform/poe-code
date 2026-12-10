import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli } from "./index.js";

const formulas = ["QUOTIENT(10;0)", "ERROR.TYPE(QUOTIENT(10;0))", "ERROR.TYPE(10/0)",
  "QUOTIENT(10;3)", "QUOTIENT(-10;3)", "QUOTIENT(5;-2)", "QUOTIENT(-5;-2)",
  "ERROR.TYPE([.A1])", "[.A1]+1"];
const expected = ["Err:502", "#N/A", "2", "3", "-3", "-2", "2", "#N/A", "Err:502"];

for (const format of ["csv", "pdf"]) for (const route of ["buffered", "command"]) {
  it(`preserves uncached ODS QUOTIENT errors in ${route} ${format}`, async () => {
    const input = createStoredZipArchive({ "content.xml": new TextEncoder().encode(`
      <office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
        xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2">
        <office:body><office:spreadsheet><table:table table:name="Data">
          ${formulas.map(formula => `<table:table-row><table:table-cell table:formula="of:=${formula}"/></table:table-row>`).join("")}
        </table:table></office:spreadsheet></office:body>
      </office:document-content>`) });
    const files = new Map([["/input.ods", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.ods", input);
    const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.ods"];
    const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "");
    const output = route === "buffered" ? files.get(`/out/input.${format}`)! : await readFuseFile(fs, `/out/input.${format}`);
    if (format === "csv") assert.equal(new TextDecoder().decode(output), expected.join("\n") + "\n");
    else {
      const pdf = PdfDocument.load(output), rows = new Map<number, string>();
      assert.equal(pdf.pageCount, 1);
      for (const glyph of pdf.getPage(0).evaluateDisplayList().glyphs) rows.set(glyph.baselineY, (rows.get(glyph.baselineY) ?? "") + glyph.unicode);
      assert.deepEqual([...rows].sort(([a], [b]) => b - a).map(([, text]) => text), expected);
    }
  });
}

// All 20 original values from LibreOffice core (MPL-2.0):
// 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573/sc/qa/unit/data/ods/opencl/math/Quotient.ods
const original = [
  [5, 2, 2],
  [4.5, 3.1, 1],
  [-10, 3, -3],
  [154.719066107646, 29.62774311, 5],
  [328.079880448058, 82.84295881, 3],
  [574.676181888208, 17.24160851, 33],
  [252.055688062683, 22.19864307, 11],
  [833.023965591565, 33.03991861, 25],
  [50.2682561054826, 90.23805486, 0],
  [502.897787839174, 52.43424897, 9],
  [3.99657036177814, 62.03393885, 0],
  [339.727922109887, 53.60002147, 6],
  [415.044949622825, 25.16058076, 16],
  [312.607471831143, 20.39312825, 15],
  [206.621766323224, 50.68880974, 4],
  [560.302497353405, 67.08534376, 8],
  [448.597277048975, 28.29407139, 15],
  [874.20977675356, 21.73164333, 40],
  [555.525118950754, 98.58715287, 5],
  [626.273122616112, 46.55028016, 13],
];

for (const format of ["csv", "pdf"]) for (const route of ["command", "sdk"]) {
  it(`keeps Calc QUOTIENT errors and uncached results in ${format} (${route})`, async () => {
    const rows = [...original, [5, -2, -2], [4.5, 0, "Err:502"], [4.5, 0, "#N/A"], [4.5, 0, 2], [4.5, 0, "#N/A"], [0, 0, "Err:502"]];
    const input = createStoredZipArchive({ "content.xml": new TextEncoder().encode(`<office:document-content
      xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
      xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"
      xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2">
      <office:automatic-styles><style:style style:name="Wide" style:family="table-column"><style:table-column-properties style:column-width="5cm"/></style:style></office:automatic-styles>
      <office:body><office:spreadsheet><table:table table:name="Data"><table:table-column table:style-name="Wide" table:number-columns-repeated="3"/>
      ${rows.map(([a, b], index) => {
        const row = index + 1, quotient = `QUOTIENT([.A${row}];[.B${row}])`;
        const formula = index === 22 ? `ERROR.TYPE(${quotient})` : index === 23 ? `ERROR.TYPE([.A${row}]/[.B${row}])`
          : index === 24 ? "ERROR.TYPE([.C22])" : quotient;
        return `<table:table-row><table:table-cell office:value-type="float" office:value="${a}"/><table:table-cell office:value-type="float" office:value="${b}"/><table:table-cell table:formula="of:=${formula}"/></table:table-row>`;
      }).join("")}</table:table></office:spreadsheet></office:body></office:document-content>`) });
    const files = new Map([["/input.ods", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.ods", input);
    const args = ["--headless", "--convert-to", format, "/input.ods"];
    let stderr = "";
    const result = route === "sdk" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.equal("stderr" in result ? result.stderr : stderr, "");
    const output = route === "sdk" ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
    if (format === "csv") assert.equal(new TextDecoder().decode(output), rows.map(row => row.join(",")).join("\n") + "\n");
    else {
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, 1);
      const paintedRows = new Map<number, string>();
      for (const glyph of pdf.getPage(0).evaluateDisplayList().glyphs)
        paintedRows.set(glyph.baselineY, (paintedRows.get(glyph.baselineY) ?? "") + glyph.unicode);
      const values = [...paintedRows].sort(([a], [b]) => b - a).map(([, text]) => text);
      assert.equal(values.length, rows.length);
      for (const [index, row] of rows.entries()) assert.ok(values[index]!.endsWith(String(row[2])), values[index]);
    }
  });
}
