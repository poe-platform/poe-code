import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readOdf } from "@poe-code/spreadsheet-format-ods/odf";
import { calcRowHeights } from "./calc-row-heights.js";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

function workbook(optimal = true, font: "default" | "row" | "column" | "cell" | "implicit" = "default"): Uint8Array {
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  const cellStyle = font === "cell" ? ' table:style-name="Child"' : "";
  const row = (count: number, value = "") => `<table:table-row table:style-name="row" table:number-rows-repeated="${count}"${font === "row" ? ' table:default-cell-style-name="Child"' : ""}><table:table-cell${cellStyle}${value ? ` office:value-type="string"><text:p>${value}</text:p></table:table-cell>` : '/>'}</table:table-row>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    mimetype: "application/vnd.oasis.opendocument.spreadsheet",
    "styles.xml": `<office:document-styles ${ns}><office:styles><style:default-style style:family="table-cell">${font === "default" ? '<style:text-properties fo:font-size="20pt"/>' : ""}</style:default-style><style:style style:name="Parent" style:family="table-cell"><style:text-properties fo:font-size="20pt"/></style:style><style:style style:name="Child" style:family="table-cell" style:parent-style-name="Parent"/></office:styles></office:document-styles>`,
    "content.xml": `<office:document-content ${ns}><office:automatic-styles><style:style style:name="sheet" style:family="table"/><style:style style:name="row" style:family="table-row"><style:table-row-properties style:row-height="12.81pt" style:use-optimal-row-height="${optimal}"/></style:style></office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Grid" table:style-name="sheet"><table:table-column${font === "column" ? ' table:default-cell-style-name="Child"' : ""}/>${row(1, "A")}${row(1, "B")}${row(2)}${row(1, "C")}${row(2)}${row(1, "D")}${row(1048568)}</table:table></office:spreadsheet></office:body></office:document-content>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
}

for (const font of ["default", "row", "column", "cell", "implicit"] as const) for (const optimal of [true, false]) {
  it(`sizes repeated blank ODS rows with ${font} fonts (optimal=${optimal}) across PDF routes`, async () => {
    const input = workbook(optimal, font), args = ["--headless", "--convert-to", "pdf", "/input.ods"];
    const files = new Map([["/input.ods", input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    const expected = optimal && font !== "implicit" ? 24 : 12.81;
    const pdf = files.get("/input.pdf")!;
    const glyphs = PdfDocument.load(pdf).getPage(0).evaluateDisplayList().glyphs;
    const positions = ["A", "B", "C", "D"].map(text => glyphs.find(g => g.unicode === text)!.baselineY);
    for (const [from, to, rows] of [[0, 1, 1], [1, 2, 3], [2, 3, 3]])
      assert.ok(Math.abs(Math.abs(positions[to!]! - positions[from!]!) - expected * rows!) < 0.01, `${font}: ${positions}`);
    for (const route of ["retained", "command"]) {
      const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.ods", input);
      const output = { async write() {} };
      const result = route === "retained"
        ? await runSofficeFileCli(args, { filesystem:fs, stdout: output, stderr: output })
        : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: output, stderr: output });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), pdf);
      assert.deepEqual(await readFuseFile(fs, "/input.ods"), input);
    }
    const saved = new TextEncoder().encode("existing destination"); files.set("/input.pdf", saved);
    assert.notEqual(runSofficeCliSync(args, files).exitCode, 0);
    assert.deepEqual(files.get("/input.pdf"), saved);
    assert.deepEqual(files.get("/input.ods"), input);
  });
}

it("keeps trailing blank rows compact and bounds automatic sizing", async () => {
  const context = { signal: new AbortController().signal, limits: defaultSsconvertLimits, own() {}, environment: { env: {}, locale: "C", timezone: "UTC" } };
  const sheet = (await readOdf(workbook(), context)).sheets[0]!;
  const sized = await calcRowHeights(sheet, context);
  assert.ok(sized.rows!.length < 15);
  assert.equal(sized.rows!.find(row => row.index === 8)!.sizePoints, 12.81);
  assert.equal(sized.rows!.find(row => row.index === 2)!.sizePoints, 24);
  // A single compact run crosses the used-grid boundary; only its used prefix grows.
  const last = 999999;
  const sparse = await calcRowHeights({ ...sheet,
    cells: [{ row: last, column: 0, value: { kind: "number", value: 1 } }],
    rows: [{ ...sheet.rows![0]!, repetitions: 1048576 }]
  }, context);
  assert.ok(sparse.rows!.length < 15);
  assert.equal(sparse.rows!.find(row => row.index === last + 1)!.sizePoints, 12.81);
  assert.equal(sparse.rows!.find(row => row.index === 8)!.repetitions, last - 7);
  await assert.rejects(calcRowHeights(sheet, { ...context, limits: { ...context.limits, workbookWork: 1 } }), /work limit/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(calcRowHeights(sheet, { ...context, signal: controller.signal }), /abort/i);
});

it("preserves PDF destinations on cancellation and output limits", async () => {
  const input = workbook(), saved = new TextEncoder().encode("existing destination");
  const args = ["--convert-to", "pdf", "/input.ods"];
  const limits = { maxOutputBytes: 100 };
  const files = new Map([["/input.ods", input], ["/input.pdf", saved]]);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(runSofficeCli(args, files, "/", { signal: controller.signal }), /abort/i);
  assert.deepEqual(files.get("/input.pdf"), saved);
  assert.deepEqual(files.get("/input.ods"), input);
  for (const route of ["retained", "command"]) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.ods", input); await writeFuseFile(fs, "/input.pdf", saved);
    const output = { async write() {} };
    if (route === "retained") {
      await assert.rejects(runSofficeFileCli(args, { filesystem:fs, limits, stdout: output, stderr: output }), /limit/i);
    } else {
      await assert.rejects(async () => createSofficeCommand({ limits }).execute({ command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: output, stderr: output }), /limit/i);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual(await readFuseFile(fs, "/input.ods"), input);
  }
});
