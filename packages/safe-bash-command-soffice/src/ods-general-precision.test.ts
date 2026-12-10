import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli } from "./index.js";

const values = [5, 4.5, 154.7190661, 29.62774311, 3.996570362, -1.005];
function fixture(precision: number | undefined, formulas: boolean): Uint8Array {
  const namespaces = `xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
    xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0"
    xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2"`;
  return createStoredZipArchive({
    "styles.xml": new TextEncoder().encode(`<office:document-styles ${namespaces}><office:styles>
      <style:default-style style:family="table-cell"><style:table-cell-properties ${precision === undefined ? "" : `style:decimal-places="${precision}"`}/></style:default-style>
      <style:style style:name="Parent" style:family="table-cell"/>
      <number:number-style style:name="Fixed"><number:number number:decimal-places="3" number:min-integer-digits="1"/></number:number-style>
    </office:styles></office:document-styles>`),
    "content.xml": new TextEncoder().encode(`<office:document-content ${namespaces}><office:automatic-styles>
      <style:style style:name="Wide" style:family="table-column"><style:table-column-properties style:column-width="2in"/></style:style>
      <style:style style:name="Inherited" style:family="table-cell" style:parent-style-name="Parent"/>
      <style:style style:name="Fixed" style:family="table-cell" style:data-style-name="Fixed"/>
    </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Data"><table:table-column table:style-name="Wide"/>
      ${values.map((value, index) => `<table:table-row><table:table-cell ${index % 2 ? 'table:style-name="Inherited"' : ""} office:value-type="float" office:value="${value}"/></table:table-row>`).join("")}
      <table:table-row><table:table-cell table:style-name="Fixed" office:value-type="float" office:value="4.5"/></table:table-row>
      ${formulas ? '<table:table-row><table:table-cell table:formula="of:=QUOTIENT([.A3];[.A4])"/></table:table-row>' : ""}
    </table:table></office:spreadsheet></office:body></office:document-content>`)
  });
}

for (const precision of [0, 2, 4, undefined]) for (const formulas of [false, true]) {
  it(`renders ODS General precision ${precision} without rounding CSV (${formulas ? "formulas" : "retained"})`, async () => {
    const input = fixture(precision, formulas);
    const expected = precision === 0 ? ["5", "5", "155", "30", "4", "-1"]
      : precision === 2 ? ["5", "4.5", "154.72", "29.63", "4", "-1.01"]
      : precision === 4 ? ["5", "4.5", "154.7191", "29.6277", "3.9966", "-1.005"] : values.map(String);
    for (const format of ["pdf", "csv"]) for (const route of ["buffered", "command"]) {
      const files = new Map([["/input.ods", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.ods", input);
      const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.ods"];
      const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "");
      const output = route === "buffered" ? files.get(`/out/input.${format}`)! : await readFuseFile(fs, `/out/input.${format}`);
      if (format === "csv") assert.equal(new TextDecoder().decode(output), [...values, 4.5, ...(formulas ? [5] : [])].join("\n") + "\n");
      else {
        const pdf = PdfDocument.load(output), rows = new Map<number, string>();
        assert.equal(pdf.pageCount, 1);
        for (const glyph of pdf.getPage(0).evaluateDisplayList().glyphs) rows.set(glyph.baselineY, (rows.get(glyph.baselineY) ?? "") + glyph.unicode);
        assert.deepEqual([...rows].sort(([a], [b]) => b - a).map(([, text]) => text), [...expected, "4.500", ...(formulas ? ["5"] : [])]);
      }
    }
  });
}
