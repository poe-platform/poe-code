import assert from "node:assert/strict";
import { it } from "node:test";
import { createEngine } from "@poe-code/spreadsheet-engine";
import { xlsxFormat } from "@poe-code/spreadsheet-format-xlsx";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

const values = [9.99200722162641e-16, -9.99200722162641e-16, 0, 0.125, -0.125];
for (const size of [11, 7]) for (const format of ["pdf", "xlsx"]) {
  it(`preserves narrow Courier General values in ${format} at ${size}pt through both APIs`, async () => {
    const input = createStoredZipArchive({ "content.xml": new TextEncoder().encode(`<office:document-content
      xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
      xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"
      xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2">
      <office:automatic-styles>
        <style:style style:name="Narrow" style:family="table-column"><style:table-column-properties style:column-width="0.8cm"/></style:style>
        <style:style style:name="Mono" style:family="table-cell"><style:text-properties fo:font-family="Courier New" fo:font-size="${size}pt"/></style:style>
      </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Data">
        <table:table-column table:style-name="Narrow" table:default-cell-style-name="Mono"/>
        ${values.map(value => `<table:table-row><table:table-cell office:value-type="float" office:value="${value}"/></table:table-row>`).join("")}
        <table:table-row><table:table-cell table:formula="of:=[.A1]" office:value-type="float" office:value="${values[0]}"/></table:table-row>
      </table:table></office:spreadsheet></office:body></office:document-content>`) });
    let reference: Uint8Array | undefined;
    for (const route of ["buffered", "command"]) {
      const files = new Map([["/input.ods", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.ods", input);
      const args = ["--headless", "--convert-to", format, "--outdir", "/out", "/input.ods"];
      const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "");
      if ("stderr" in result) assert.equal(result.stderr, "");
      const output = route === "buffered" ? files.get(`/out/input.${format}`)! : await readFuseFile(fs, `/out/input.${format}`);
      assert.deepEqual(route === "buffered" ? files.get("/input.ods") : await readFuseFile(fs, "/input.ods"), input);
      if (reference) assert.deepEqual(format === "xlsx" ? readZipArchiveEntries(output) : output,
        format === "xlsx" ? readZipArchiveEntries(reference) : reference);
      reference = output;
      if (format === "pdf") {
        const pdf = PdfDocument.load(output), rows = new Map<number, string>();
        assert.equal(pdf.pageCount, 1);
        const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
        assert.ok(glyphs.every(glyph => glyph.fontName?.includes("LiberationMono")));
        for (const glyph of glyphs) rows.set(glyph.baselineY, (rows.get(glyph.baselineY) ?? "") + glyph.unicode);
        const text = [...rows].sort(([a], [b]) => b - a).map(([, text]) => text);
        assert.deepEqual(text, size === 11 ? ["###", "###", "0", "0.1", "0", "###"]
          : ["1E-15", "-1E-15", "0", "0.125", "-0.125", "1E-15"]);
      } else {
        const engine = createEngine({ formats: [xlsxFormat] });
        try {
          const book = await engine.readWorkbook({ kind: "stream", filename: "input.xlsx", source: [output] }, {}, { signal: new AbortController().signal });
          assert.deepEqual(book.sheets[0]!.cells.map(cell => ({ ...(cell.cachedResult ?? cell.value) })),
            [...values, values[0]].map(value => ({ kind: "number", value })));
          assert.equal(book.sheets[0]!.cells[5]!.formula, "=A1");
        } finally { await engine.dispose(); }
      }
    }
  });
}
