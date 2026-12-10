import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, PdfPage } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice/core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573, MPL-2.0:
// chart2/qa/extras/data/xlsx/tdfPieNumFormat.xlsx (unmodified).
// SHA256 ff6dd753b8dcadae997b621df8a0181c6eeafac734f3920aa66c040435d6a24a.
const original = new Uint8Array(readFileSync(new URL("./fixtures/pie-number-format.xlsx", import.meta.url)));
const percent = '<c:numFmt formatCode="0.00%" sourceLinked="0"/>';
const decimal = '<c:numFmt formatCode="0.00" sourceLinked="0"/>';

let originalWedges: unknown;

for (const control of ["original", "decimal", "hidden", "letter", "point", "chart", "linked", "linked-cells", "explicit-cells", "unformatted"]) {
  it(`formats pie raw values: ${control}, through both APIs`, async t => {
    const entries = readZipArchiveEntries(original), encode = new TextEncoder(), decode = new TextDecoder();
    const path = "xl/charts/chart1.xml";
    let xml = decode.decode(entries.get(path)!);
    if (control === "decimal") xml = xml.replace(percent, decimal);
    if (control === "hidden") xml = xml.replaceAll('<c:showVal val="1"/>', '<c:showVal val="0"/>');
    if (control === "point") xml = xml.replace("<c:dLbls>", `<c:dLbls><c:dLbl><c:idx val="1"/>${decimal}</c:dLbl>`);
    if (control === "chart") xml = xml.replace(percent, "").replace("</c:ser><c:dLbls>", `</c:ser><c:dLbls>${decimal}`);
    if (control === "linked" || control === "linked-cells") xml = xml.replace(percent, '<c:numFmt formatCode="0.00%" sourceLinked="true"/>');
    if (control === "unformatted") xml = xml.replace(percent, "");
    if (control === "linked-cells" || control === "explicit-cells") {
      const styles = "xl/styles.xml", sheet = "xl/worksheets/sheet1.xml";
      entries.set(styles, encode.encode(decode.decode(entries.get(styles)!).replace('<cellXfs count="1">', '<cellXfs count="2">').replace('</cellXfs>', '<xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>')));
      entries.set(sheet, encode.encode(decode.decode(entries.get(sheet)!).replace('<c r="B2">', '<c r="B2" s="1">')));
    }
    entries.set(path, encode.encode(xml));
    if (control === "letter") {
      const sheet = "xl/worksheets/sheet1.xml";
      entries.set(sheet, encode.encode(decode.decode(entries.get(sheet)!).replace("</worksheet>", '<pageSetup paperSize="1" orientation="portrait"/></worksheet>')));
    }
    const input = control === "original" ? original : createStoredZipArchive(Object.fromEntries(entries));
    let reference: Uint8Array | undefined;
    for (const route of ["buffered", "command"]) {
      const drawText = t.mock.method(PdfPage.prototype, "drawText");
      const drawPath = t.mock.method(PdfPage.prototype, "drawPath");
      const files = new Map([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.xlsx", input);
      const args = ["--headless", "--convert-to", "pdf", "/input.xlsx"];
      let stderr = "";
      const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decode.decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      // Chart text is rasterized in the PDF. Inspect the actual drawing calls, not cell text.
      const labels = drawText.mock.calls.filter(call => call.arguments[1]?.size === 8).map(call => call.arguments[0]);
      const expected = control === "hidden" ? [] : [1, 2, 3, 4].map(value =>
        control === "linked" || control === "unformatted" || control === "linked-cells" && value !== 2 ? String(value)
          : control === "decimal" || control === "chart" || (control === "point" || control === "linked-cells") && value === 2 ? value.toFixed(2) : `${value * 100}.00%`);
      assert.deepEqual(labels, [...expected, "a", "b", "c", "d"]);
      assert.ok(!labels.includes("10.00%"), "raw value 1 is 100%, not its 10% share of the pie");
      const wedges = drawPath.mock.calls.filter(call => call.arguments[0].length > 10);
      assert.equal(wedges.length, 4, "all four wedges remain");
      const geometry = wedges.map(call => call.arguments);
      if (originalWedges) assert.deepEqual(geometry, originalWedges, "formatting leaves wedge geometry and colors unchanged");
      else originalWedges = geometry;
      drawText.mock.restore();
      drawPath.mock.restore();
      const output = route === "buffered" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
      if (reference) assert.deepEqual(output, reference, "command and SDK agree");
      reference = output;
      const pdf = PdfDocument.load(output);
      if (control === "letter") assert.equal(pdf.pageCount, 1);
      assert.equal(pdf.getPage(0).evaluateDisplayList().images.length, 1);
      assert.deepEqual(route === "buffered" ? files.get("/input.xlsx") : await readFuseFile(fs, "/input.xlsx"), input);
    }
  });
}
