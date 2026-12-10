import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

// LibreOffice core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573,
// sc/qa/unit/data/xlsx/tdf169326_ignore_line_breaks_in_referenced_cells.xlsx.
const original = new Uint8Array(readFileSync(new URL("./fixtures/referenced-line-breaks.xlsx", import.meta.url)));
const encode = (text: string) => new TextEncoder().encode(text);
function workbook(text: string, literal: boolean, wrap: boolean): Uint8Array {
  const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    ...xlsxMetadata("Sheet1"),
    "xl/styles.xml": `<styleSheet xmlns="${ns}"><cellXfs><xf/><xf><alignment wrapText="1"/></xf></cellXfs></styleSheet>`,
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}"><cols><col min="1" max="2" width="20" customWidth="1"/></cols><sheetData><row r="1" ht="42" customHeight="1"><c r="A1" s="1" t="inlineStr"><is><t>${text}</t></is></c></row><row r="2" ht="28.5" customHeight="1"><c r="B2" s="${wrap ? 1 : 0}" ${literal ? 't="inlineStr"' : ''}>${literal ? `<is><t>${text}</t></is>` : '<f>A1</f>'}</c></row></sheetData></worksheet>`
  }).map(([path, xml]) => [path, encode(xml)])));
}

for (const variant of ["original", "uncached", "changed", "wrapped", "inline-off", "inline-on"]) {
  const text = variant === "changed" ? "Alpha\nBeta" : "Hello\nWorld";
  const literal = variant.startsWith("inline");
  const input = variant === "original" ? original : workbook(text, literal, variant === "wrapped" || variant === "inline-on");
  for (const format of ["csv", "html", "pdf"]) for (const route of format === "pdf" ? ["async", "command"] : ["async", "sync", "command"]) {
    test(`XLSX referenced line breaks: ${variant}, ${format}, ${route}`, async () => {
      const files = new Map([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.xlsx", input);
      const args = ["--headless", "--convert-to", format, "/input.xlsx"];
      let stderr = "";
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const output = route === "command" ? await readFuseFile(fs, `/input.${format}`) : files.get(`/input.${format}`)!;
      assert.deepEqual(route === "command" ? await readFuseFile(fs, "/input.xlsx") : files.get("/input.xlsx"), input);
      const joined = text.replaceAll("\n", "");
      if (format === "csv") assert.equal(new TextDecoder().decode(output), `"${text}",\n,${literal ? `"${text}"` : joined}\n`);
      else if (format === "html") assert.ok(new TextDecoder().decode(output).includes(literal ? text : joined), new TextDecoder().decode(output));
      else {
        const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
        assert.equal(glyphs.map(g => g.unicode).join(""), joined + joined);
        const resultGlyphs = glyphs.slice(joined.length);
        assert.equal(new Set(resultGlyphs.map(g => g.baselineY)).size, variant === "inline-on" ? 2 : 1);
        assert.equal(new Set(glyphs.slice(0, joined.length).map(g => g.baselineY)).size, 2);
      }
    });
  }
}

test("fresh ODS references and multiline CSV retain line breaks", async () => {
  const input = createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.spreadsheet"),
    "content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2"><office:body><office:spreadsheet><table:table table:name="Sheet1"><table:table-row><table:table-cell office:value-type="string"><text:p>Hello<text:line-break/>World</text:p></table:table-cell><table:table-cell table:formula="of:=[.A1]"/></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`)
  });
  const files = new Map([["/input.ods", input]]);
  const result = await runSofficeCli(["--convert-to", "csv", "/input.ods"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(files.get("/input.csv")), '"Hello\nWorld","Hello\nWorld"\n');
  const csv = new Map([["/literal.csv", encode('"Hello\nWorld"\n')]]);
  const html = await runSofficeCli(["--convert-to", "html", "/literal.csv"], csv);
  assert.equal(html.exitCode, 0, html.stderr);
  assert.ok(new TextDecoder().decode(csv.get("/literal.html")).includes("Hello\nWorld"));
});
