import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

function workbook(optimal: boolean, height = "0.452cm", wrap = false, hidden = false, merged = false): Uint8Array {
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    mimetype: "application/vnd.oasis.opendocument.spreadsheet",
    "styles.xml": `<office:document-styles ${ns}><office:styles><style:style style:name="Default" style:family="table-cell"><style:text-properties fo:font-size="10pt"/></style:style><style:style style:name="Heading" style:family="table-cell" style:parent-style-name="Default"><style:text-properties fo:font-size="24pt" fo:font-weight="bold"/><style:table-cell-properties fo:wrap-option="${wrap ? "wrap" : "no-wrap"}"/></style:style></office:styles></office:document-styles>`,
    "content.xml": `<office:document-content ${ns}><office:automatic-styles><style:style style:name="sheet" style:family="table"/><style:style style:name="row" style:family="table-row"><style:table-row-properties style:row-height="${height}" style:use-optimal-row-height="${optimal}"/></style:style><style:style style:name="col" style:family="table-column"><style:table-column-properties style:column-width="60pt"/></style:style></office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Sheet1" table:style-name="sheet"><table:table-column table:style-name="col"/><table:table-row table:style-name="row"${hidden ? ' table:visibility="collapse"' : ""}><table:table-cell table:style-name="Heading" office:value-type="string"${merged ? ' table:number-columns-spanned="2"' : ""}><text:p>${wrap ? "test test test" : "test"}</text:p></table:table-cell>${merged ? '<table:covered-table-cell/>' : ""}</table:table-row><table:table-row><table:table-cell office:value-type="string"><text:p>Next</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
}

for (const retained of [false, true]) for (const optimal of [false, true]) for (const wrap of [false, true]) {
  it(`honors ODS optimal row height (retained=${retained}, optimal=${optimal}, wrap=${wrap})`, async () => {
    const input = workbook(optimal, "0.452cm", wrap), files = new Map([["/input.ods", input]]);
    const args = ["--convert-to", "pdf", "/input.ods"];
    const filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/input.ods", input);
    const result = retained ? await runSofficeFileCli(args, { filesystem:filesystem, stdout: { async write() {} }, stderr: { async write() {} } }) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(retained ? await readFuseFile(filesystem, "/input.pdf") : files.get("/input.pdf")!);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const text = glyphs.slice(0, glyphs.findIndex(g => g.unicode === "N"));
    assert.equal(text.map(g => g.unicode).join("").split(" ").join(""), wrap ? "testtesttest" : "test");
    const clipped = text.some(g => g.clipRect && (g.bbox[3] > g.clipRect[3] + 0.01 || g.bbox[1] < g.clipRect[1] - 0.01));
    assert.equal(clipped, !optimal, "only the fixed row should clip text");
    if (wrap && optimal) assert.ok(new Set(text.map(g => g.baselineY)).size > 1);
  });
}

for (const [height, hidden, merged] of [["1.2cm", false, false], ["0.452cm", true, false], ["0.452cm", false, true]] as const) {
  it(`preserves ODS fixed, hidden and merged geometry (${height}, ${hidden}, ${merged})`, async () => {
    const outputs: Uint8Array[] = [];
    for (const optimal of [false, true]) {
      const files = new Map([["/input.ods", workbook(optimal, height, false, hidden, merged)]]);
      const result = await runSofficeCli(["--convert-to", "pdf", "/input.ods"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      outputs.push(files.get("/input.pdf")!);
    }
    assert.deepEqual(outputs[0], outputs[1]);
  });
}

it("bounds optimal row measurement and honors cancellation", async () => {
  const { readOdf } = await import("@poe-code/spreadsheet-format-ods/odf");
  const { defaultSsconvertLimits } = await import("@poe-code/spreadsheet-engine");
  const { calcRowHeights } = await import("./calc-row-heights.js");
  const controller = new AbortController();
  const context = { signal: controller.signal, limits: defaultSsconvertLimits, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" } };
  const sheet = (await readOdf(workbook(true), context)).sheets[0]!;
  await assert.rejects(calcRowHeights(sheet, { ...context, limits: { ...context.limits, workbookWork: 1 } }), /work limit/);
  controller.abort();
  await assert.rejects(calcRowHeights(sheet, context), /abort/i);
});
