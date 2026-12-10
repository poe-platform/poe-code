import assert from "node:assert/strict";
import { it } from "node:test";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { createEngine } from "@poe-code/spreadsheet-engine";
import { xlsxFormat } from "@poe-code/spreadsheet-format-xlsx";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

const values = [12.0775862068965, 10.2712609970674, 9.60246744345442];
const formats = ["General", "0", "0.00"];
function fixture(precision: number, formulas: boolean): Uint8Array {
  const namespaces = `xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
    xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0"
    xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2"`;
  return createStoredZipArchive({
    "styles.xml": new TextEncoder().encode(`<office:document-styles ${namespaces}><office:styles>
      <style:default-style style:family="table-cell"><style:table-cell-properties style:decimal-places="${precision}"/></style:default-style>
      ${[undefined, 0, 2].map((digits, index) => `<number:number-style style:name="N${index}"><number:number number:min-integer-digits="1" ${digits === undefined ? "" : `number:decimal-places="${digits}"`}/></number:number-style>`).join("")}
    </office:styles></office:document-styles>`),
    "content.xml": new TextEncoder().encode(`<office:document-content ${namespaces}><office:automatic-styles>
      <style:style style:name="Wide" style:family="table-column"><style:table-column-properties style:column-width="2in"/></style:style>
      ${formats.map((_, index) => `<style:style style:name="ce${index}" style:family="table-cell" style:data-style-name="N${index}"/>`).join("")}
    </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Data"><table:table-column table:style-name="Wide"/>
      ${formats.flatMap((_, index) => values.map(value => `<table:table-row><table:table-cell table:style-name="ce${index}" ${formulas ? `table:formula="of:=${value}"` : `office:value-type="float" office:value="${value}"`}/></table:table-row>`)).join("")}
    </table:table></office:spreadsheet></office:body></office:document-content>`)
  });
}

type Node = DefaultTreeAdapterMap["node"];
function text(node: Node): string {
  return "value" in node ? node.value : "childNodes" in node ? node.childNodes.map(text).join("") : "";
}
function htmlCells(node: Node): string[] {
  return "tagName" in node && node.tagName === "td" ? [text(node)] : "childNodes" in node ? node.childNodes.flatMap(htmlCells) : [];
}

for (const precision of [2, 4]) for (const formulas of [false, true]) {
  it(`preserves automatic ODS precision ${precision} in PDF, HTML, XLSX and CSV (${formulas ? "uncached formulas" : "values"})`, async () => {
    const input = fixture(precision, formulas), original = input.slice();
    const expected = [...(precision === 2 ? ["12.08", "10.27", "9.6"] : ["12.0776", "10.2713", "9.6025"]), "12", "10", "10", "12.08", "10.27", "9.60"];
    for (const spec of ["pdf", "html", "xlsx", "csv", ...[0, 1, -1].map(sheet => `csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,true,false,false,${sheet}`)]) {
      const format = spec.split(":")[0]!, shown = spec.includes(":"), basename = shown && !spec.endsWith(",0") ? "input-Data" : "input";
      let reference: Uint8Array | undefined;
      for (const route of ["buffered", "command"]) {
        const files = new Map([["/input.ods", input]]), fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/input.ods", input);
        const args = ["--headless", "--convert-to", spec, "--outdir", "/out", "/input.ods"];
        let stderr = "";
        const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
          command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
          stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
        assert.equal("stderr" in result ? result.stderr : stderr, "");
        const output = route === "buffered" ? files.get(`/out/${basename}.${format}`)! : await readFuseFile(fs, `/out/${basename}.${format}`);
        if (reference) assert.deepEqual(format === "xlsx" ? readZipArchiveEntries(output) : output,
          format === "xlsx" ? readZipArchiveEntries(reference) : reference);
        reference = output;
        assert.deepEqual(input, original);
        assert.deepEqual(await readFuseFile(fs, "/input.ods"), original);
        if (format === "csv") assert.equal(new TextDecoder().decode(output), (shown ? expected : formats.flatMap(() => values)).join("\n") + "\n");
        else if (format === "html") assert.deepEqual(htmlCells(parse(new TextDecoder().decode(output))), expected);
        else if (format === "pdf") {
          const pdf = PdfDocument.load(output), rows = new Map<number, string>();
          assert.equal(pdf.pageCount, 1);
          for (const glyph of pdf.getPage(0).evaluateDisplayList().glyphs)
            rows.set(glyph.baselineY, (rows.get(glyph.baselineY) ?? "") + glyph.unicode);
          assert.deepEqual([...rows].sort(([a], [b]) => b - a).map(([, value]) => value), expected);
        } else {
          const engine = createEngine({ formats: [xlsxFormat] });
          try {
            const book = await engine.readWorkbook({ kind: "stream", filename: "input.xlsx", source: [output] }, {}, { signal: new AbortController().signal });
            assert.deepEqual(book.sheets[0]!.cells.map(cell => [cell.format ?? "General", { ...cell.value }, cell.formula]),
              formats.flatMap(pattern => values.map(value => [pattern, { kind: "number", value }, formulas ? `=${value}` : undefined])));
          } finally { await engine.dispose(); }
        }
      }
    }
  });
}
