import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice core sc/qa/extras/testdocuments/cond_format_merge.ods
// at 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0).
for (const representation of ["original", "legacy", "calcext"]) {
  for (const populated of [false, true]) for (const referenced of [42, 43]) {
    it(`paints blank relative conditional fills (${representation}, populated=${populated}, B1=${referenced})`, async () => {
      const entries = readZipArchiveEntries(await readFile(new URL("./fixtures/cond_format_merge.ods", import.meta.url)));
      let xml = new TextDecoder().decode(entries.get("content.xml")!);
      if (representation === "legacy") {
        const start = xml.indexOf("<calcext:conditional-formats>");
        xml = xml.slice(0, start) + xml.slice(xml.indexOf("</calcext:conditional-formats>") + "</calcext:conditional-formats>".length);
      }
      if (representation === "calcext") while (xml.includes("<style:map ")) {
        const start = xml.indexOf("<style:map ");
        xml = xml.slice(0, start) + xml.slice(xml.indexOf("/>", start) + 2);
      }
      if (populated) xml = xml.replace('table:style-name="ce1"/>', 'table:style-name="ce1" office:value-type="float" office:value="1"><text:p>1</text:p></table:table-cell>');
      xml = xml.replace('office:value="42"', `office:value="${referenced}"`);
      entries.set("content.xml", new TextEncoder().encode(xml));
      const input = createStoredZipArchive(Object.fromEntries(entries));
      let reference: Uint8Array | undefined;
      for (const route of ["async", "command"]) {
        const files = new Map([["/input.ods", input]]), fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/input.ods", input);
        const args = ["--headless", "--convert-to", "pdf", "/input.ods"];
        let stderr = "";
        const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
          command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
        const output = route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
        const pdf = PdfDocument.load(output);
        assert.equal(pdf.pageCount, 1);
        const display = pdf.getPage(0).evaluateDisplayList();
        assert.equal(display.glyphs.filter(glyph => glyph.unicode === "4").length, 11, "all eleven original numeric values remain printed");
        const red = display.paths.filter(path => path.fillColor && Math.round(path.fillColor.r * 255) === 237 && path.segments.some(segment => "x" in segment && segment.x > 240 && segment.x < 260));
        assert.equal(red.length, referenced === 42 ? 3 : 2, "only D1 (when B1=42), D5 and D7 are red");
        const rows = red.map(path => Math.round(Math.min(...path.segments.flatMap(segment => "y" in segment ? [segment.y] : [])))).sort((a, b) => a - b);
        assert.deepEqual(rows, referenced === 42 ? [674, 700, 751] : [674, 700], "D2, D6 and D8 remain unfilled");
        assert.ok(pdf.extractText().includes("Sheet1"));
        assert.ok(pdf.extractText().includes("Page 1"));
        if (reference) assert.deepEqual(output, reference, "retained and buffered routes agree");
        reference = output;
      }
    });
  }
}

it("bounds whole-column conditions and repeated blank style tails without expanding them", async () => {
  const { readOdf } = await import("@poe-code/spreadsheet-format-ods/odf");
  const { defaultSsconvertLimits } = await import("@poe-code/spreadsheet-engine");
  const { calcPdf } = await import("./calc-pdf.js");
  const entries = readZipArchiveEntries(await readFile(new URL("./fixtures/cond_format_merge.ods", import.meta.url)));
  const xml = new TextDecoder().decode(entries.get("content.xml")!)
    .replace("<calcext:conditional-formats>", '<table:table-row table:number-rows-repeated="1048568" table:default-cell-style-name="ce6"><table:table-cell table:number-columns-repeated="1024"/></table:table-row><calcext:conditional-formats>')
    .replace('calcext:target-range-address="Sheet1.D5:Sheet1.D8"', 'calcext:target-range-address="Sheet1.D5:Sheet1.D1048576"');
  entries.set("content.xml", new TextEncoder().encode(xml));
  const input = createStoredZipArchive(Object.fromEntries(entries));
  const context = { signal: new AbortController().signal, limits: { ...defaultSsconvertLimits, cells: 100, workbookNodes: 10000, workbookWork: 2000000 },
    own() {}, environment: { env: {}, locale: "C", timezone: "UTC" } };
  const book = await readOdf(input, context);
  assert.equal(book.sheets[0]!.cells.length, 11);
  assert.ok(book.sheets[0]!.unsupportedRecords!.length < 100, "million-row styles stay compact");
  assert.ok(calcPdf.write);
  await assert.rejects(() => calcPdf.write!(book, [], { ...context, limits: { ...context.limits, cells: 11 } }), /conditional cell limit/);
  const files = new Map([["/input.ods", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.ods"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const fills = pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor && path.segments.some(segment => "x" in segment && segment.x > 240 && segment.x < 260));
  assert.equal(fills.length, 3);
});
