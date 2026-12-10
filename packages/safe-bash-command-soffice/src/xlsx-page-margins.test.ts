import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice/core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573, MPL-2.0:
// chart2/qa/extras/data/xlsx/tdf119138-missing-autotitledeleted.xlsx
// SHA256: 5f933913bb9a6c5c9404b778dc0d8e2f78c3eeb07cfb20087b19ddd47908cca1.
const original = readFileSync(new URL("./fixtures/missing-page-margins.xlsx", import.meta.url));
for (const [name, margins, pages] of [
  ["absent", "", 1],
  ["one inch", 'left="1" right="1" top="1" bottom="1" header="0" footer="0"', 1],
  ["Calc defaults", 'left="0.747916666666667" right="0.747916666666667" top="0.984027777777778" bottom="0.984027777777778" header="0.511811023622047" footer="0.511811023622047"', 1],
  ["large", 'left="1" right="1" top="1.6666666666666667" bottom="1.6666666666666667" header="0" footer="0"', 2],
  ["original", "", 2],
  ["all charts, one inch", 'left="1" right="1" top="1" bottom="1" header="0" footer="0"', 2]
] as const) it(`uses Calc page margins (${name}) through both APIs`, async () => {
  const entries = readZipArchiveEntries(original), encode = new TextEncoder(), decode = new TextDecoder();
  if (name !== "original" && name !== "all charts, one inch") {
    const drawing = decode.decode(entries.get("xl/drawings/drawing1.xml")!);
    const anchor = drawing.split("<oneCellAnchor>")[3]!.split("</oneCellAnchor>")[0]!;
    entries.set("xl/drawings/drawing1.xml", encode.encode(drawing.slice(0, drawing.indexOf("<oneCellAnchor>")) + "<oneCellAnchor>" + anchor + "</oneCellAnchor></wsDr>"));
  }
  if (name !== "original") {
    const sheet = decode.decode(entries.get("xl/worksheets/sheet1.xml")!);
    entries.set("xl/worksheets/sheet1.xml", encode.encode(sheet.replace("<drawing ",
      (margins ? `<pageMargins ${margins}/>` : "") + '<pageSetup paperSize="9" orientation="portrait"/><drawing ')));
  }
  const input = name === "original" ? new Uint8Array(original) : createStoredZipArchive(Object.fromEntries(entries));
  let reference: Uint8Array | undefined;
  for (const route of ["buffered", "command"]) {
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
    assert.deepEqual(route === "buffered" ? files.get("/chart.xlsx") : await readFuseFile(fs, "/chart.xlsx"), input);
    assert.equal("stderr" in result ? result.stderr : stderr, "");
    assert.ok(pdf.getPage(0).extractText().includes("Batch 1"));
    const image = pdf.getPage(0).evaluateDisplayList().images[0]!;
    assert.ok(image, "chart is retained");
    if (pages === 1) {
      assert.ok(image.clipRect && image.matrix[5] >= image.clipRect[1], "bottom chart edge fits");
      if (name === "absent" || name === "Calc defaults") assert.ok(Math.abs(image.matrix[4] - 56.35) < 0.1, "Calc left margin plus chart padding");
    }
  }
});
