import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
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
    const files = new Map([["/input.ods", input]]), fs = new MemoryFileSystem();
    await fs.writeFile("/input.ods", input);
    const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.ods"];
    const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "");
    const output = route === "buffered" ? files.get(`/out/input.${format}`)! : await fs.readFile(`/out/input.${format}`);
    if (format === "csv") assert.equal(new TextDecoder().decode(output), expected.join("\n") + "\n");
    else {
      const pdf = PdfDocument.load(output), rows = new Map<number, string>();
      assert.equal(pdf.pageCount, 1);
      for (const glyph of pdf.getPage(0).evaluateDisplayList().glyphs) rows.set(glyph.baselineY, (rows.get(glyph.baselineY) ?? "") + glyph.unicode);
      assert.deepEqual([...rows].sort(([a], [b]) => b - a).map(([, text]) => text), expected);
    }
  });
}
