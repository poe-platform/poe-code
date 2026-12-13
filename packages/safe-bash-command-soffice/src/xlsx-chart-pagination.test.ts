import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice/core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573, MPL-2.0:
// chart2/qa/extras/data/xlsx/tdf119138-missing-autotitledeleted.xlsx
// Original SHA256: 5f933913bb9a6c5c9404b778dc0d8e2f78c3eeb07cfb20087b19ddd47908cca1.
// Retain only the first oneCellAnchor and move it to A10, leaving all other ZIP parts unchanged.
const original = readFileSync(new URL("./fixtures/column-axis-titles.xlsx", import.meta.url));
for (const [name, width, pages] of [
  ["default", 5400000, 1], ["A4", 5400000, 1], ["narrow", 4000000, 1],
  ["overflow", 6000000, 2], ["print-area", 5400000, 2], ["cell", 5400000, 2],
  ["manual-break", 5400000, 2]
] as const) it(`paginates the physical chart extent (${name})`, async () => {
  const entries = readZipArchiveEntries(original), encode = new TextEncoder(), decode = new TextDecoder();
  entries.set("xl/drawings/drawing1.xml", encode.encode(decode.decode(entries.get("xl/drawings/drawing1.xml")!)
    .replace('cx="5400000"', `cx="${width}"`)));
  let sheet = decode.decode(entries.get("xl/worksheets/sheet1.xml")!);
  if (name !== "default") sheet = sheet.replace("<drawing ", '<pageMargins left="1" right="1" top="1" bottom="1" header="0" footer="0"/><pageSetup paperSize="9" orientation="portrait"/><drawing ');
  if (name === "cell") sheet = sheet.replace('</row></sheetData>', '</row><row r="8"><c r="I8" t="inlineStr"><is><t>Keep me</t></is></c></row></sheetData>');
  if (name === "manual-break") sheet = sheet.replace("</worksheet>", '<colBreaks count="1" manualBreakCount="1"><brk id="8" min="0" max="1048575" man="1"/></colBreaks></worksheet>');
  entries.set("xl/worksheets/sheet1.xml", encode.encode(sheet));
  if (name === "print-area") entries.set("xl/workbook.xml", encode.encode(decode.decode(entries.get("xl/workbook.xml")!)
    .replace("<definedNames/>", '<definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">Sheet!$A$1:$I$25</definedName></definedNames>')));
  const input = createStoredZipArchive(Object.fromEntries(entries));
  let reference: Uint8Array | undefined;
  // Keep API parity for one-page fit and two-page overflow; retain every pagination control.
  for (const route of name === "default" || name === "overflow" ? ["buffered", "command"] : ["buffered"]) {
    const files = new Map([["/chart.xlsx", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/chart.xlsx", input);
    const args = ["--headless", "--convert-to", "pdf", "/chart.xlsx"];
    let stderr = "";
    const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decode.decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const bytes = route === "buffered" ? files.get("/chart.pdf")! : await readFuseFile(fs, "/chart.pdf");
    if (reference) assert.deepEqual(bytes, reference);
    reference = bytes;
    const pdf = PdfDocument.load(bytes);
    assert.equal(pdf.pageCount, pages);
    const images = Array.from({length: pages}, (_, page) => pdf.getPage(page).evaluateDisplayList().images[0]!);
    assert.ok(images.every(image => image), "chart is retained on each page");
    if (pages === 1) {
      const image = images[0]!;
      assert.ok(image.clipRect && (image.matrix[4] + image.matrix[0]) <= image.clipRect[2], "the right chart edge is not clipped");
      assert.ok(image.clipRect && image.matrix[5] >= image.clipRect[1], "the bottom chart edge is not clipped");
    }
    if (name === "overflow") {
      assert.deepEqual(images[0]!.decodedRgba, images[1]!.decodedRgba);
      assert.ok(images[1]!.clipRect && (images[1]!.matrix[4] + images[1]!.matrix[0]) > images[1]!.clipRect[0] + 40, "continuation includes the overflowing chart content");
    }
    if (name === "cell") assert.ok(pdf.getPage(1).extractText().includes("Keep me"));
  }
});
