import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { readOdf } from "@poe-code/spreadsheet-format-ods/odf";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { localReferenceRange } from "@poe-code/spreadsheet-engine/formulas/local-references";
import { parseExpression } from "@poe-code/spreadsheet-engine/formulas/parser";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli } from "./index.js";

async function convert(input: Uint8Array, route: string) {
  const args = ["--convert-to", "pdf", "--outdir", "/out", "/input.ods"];
  if (route === "buffered") {
    const files = new Map([["/input.ods", input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(files.get("/input.ods"), input);
    return files.get("/out/input.pdf")!;
  }
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.ods", input);
  let stderr = "";
  const result = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } } });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/input.ods"), input);
  return readFuseFile(fs, "/out/input.pdf");
}

// LibreOffice core (MPL-2.0), sc/qa/unit/tiledrendering/data/PrintRanges.ods,
// revision 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573; original SHA256:
// f8daa1975049bb99b188c073cce4647443e85c9283daf075a7c4ef2537bb4748.
// XML-parsed controls change only the print selection to A1, or add C7's value.
for (const variant of ["", "-a1", "-c7"]) it(`honors ODS print selection ${variant || "(empty C7)"} through both APIs`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/print-ranges${variant}.ods`, import.meta.url)));
  const buffered = await convert(input, "buffered"), command = await convert(input, "command");
  assert.deepEqual(command, buffered);
  const pdf = PdfDocument.load(buffered);
  assert.equal(pdf.pageCount, 1);
  const text = pdf.extractText();
  assert.ok(text.includes("Sayfa1"));
  assert.ok(text.includes("Sayfa 1"));
  assert.equal(text.includes("Hello world."), variant === "-a1");
  assert.equal(text.includes("PRINT-ME"), variant === "-c7");
  if (variant === "-c7") {
    const control = PdfDocument.load(await convert(new Uint8Array(await readFile(new URL("./fixtures/print-ranges-a1.ods", import.meta.url))), "buffered"));
    const origin = control.getPage(0).evaluateDisplayList().glyphs.find(g => g.unicode === "H")!;
    const selected = pdf.getPage(0).evaluateDisplayList().glyphs.find(g => g.unicode === "P")!;
    assert.equal(selected.matrix[4], origin.matrix[4]);
    assert.ok(Math.abs(selected.baselineY - origin.baselineY) < 1, "selected cells start at the print origin");
  }
});

function fixture(selection?: string, sheetName = "O'Brien. Sheet", second = false) {
  const encode = (value: string) => new TextEncoder().encode(value);
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.spreadsheet"),
    "styles.xml": encode(`<office:document-styles xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:styles><style:style style:name="sheet" style:family="table" style:master-page-name="Default"/></office:styles><office:master-styles><style:master-page style:name="Default"><style:header><text:p>HEADER <text:page-number>1</text:page-number></text:p></style:header><style:footer><text:p>FOOTER <text:page-number>1</text:page-number></text:p></style:footer></style:master-page></office:master-styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet><table:table table:style-name="sheet" table:name="${sheetName}"${selection === undefined ? "" : ` table:print-ranges="${selection}"`}>
      <table:table-row><table:table-cell office:value-type="string"><text:p>EXCLUDED</text:p></table:table-cell></table:table-row>
      <table:table-row table:number-rows-repeated="5"><table:table-cell/></table:table-row>
      <table:table-row><table:table-cell table:number-columns-repeated="2"/><table:table-cell office:value-type="string"><text:p>SELECTED</text:p></table:table-cell></table:table-row>
      ${second ? '<table:table-row><table:table-cell table:number-columns-repeated="3"/><table:table-cell office:value-type="string"><text:p>SECOND</text:p></table:table-cell></table:table-row>' : ""}
    </table:table></office:spreadsheet></office:body></office:document-content>`)
  });
}

for (const route of ["buffered", "command"]) {
  it(`keeps implicit ODS print extents (${route})`, async () => {
    const pdf = PdfDocument.load(await convert(fixture(), route));
    assert.equal(pdf.pageCount, 1);
    assert.ok(pdf.extractText().includes("EXCLUDED"));
    assert.ok(pdf.extractText().includes("SELECTED"));
  });
}

// Native LibreOffice 26.8 skips the empty member in either order; a populated
// second member gets its own page. Quoted sheet names have the same behavior.
for (const sheetName of ["Sayfa1", "O'Brien. Sheet"]) for (const reverse of [false, true]) for (const second of [false, true]) {
  it(`omits empty ODS range members with API parity (${sheetName}, reverse=${reverse}, second=${second})`, async () => {
    const prefix = sheetName === "Sayfa1" ? "Sayfa1." : "$'O''Brien. Sheet'.";
    const ranges = [`${prefix}$C$7:.$C$7`, `${prefix}$D$8:.$D$8`];
    if (reverse) ranges.reverse();
    const input = fixture(ranges.join("  "), sheetName, second);
    const bytes = await convert(input, "buffered");
    assert.deepEqual(await convert(input, "command"), bytes);
    const pdf = PdfDocument.load(bytes);
    assert.equal(pdf.pageCount, second ? 2 : 1);
    assert.ok(!pdf.extractText().includes("EXCLUDED"));
    const markers = second ? (reverse ? ["SECOND", "SELECTED"] : ["SELECTED", "SECOND"]) : ["SELECTED"];
    for (const [index, marker] of markers.entries()) {
      const text = pdf.getPage(index).extractText();
      assert.ok(text.includes(marker), text);
      assert.ok(text.includes(`HEADER ${index + 1}`), text);
      assert.ok(text.includes(`FOOTER ${index + 1}`), text);
    }
  });
}

// Native LibreOffice 26.8 emits one fallback page when every member is empty.
for (const sheetName of ["Sayfa1", "O'Brien. Sheet"]) for (const reverse of [false, true]) {
  it(`keeps one blank ODS fallback page with API parity (${sheetName}, reverse=${reverse})`, async () => {
    const prefix = sheetName === "Sayfa1" ? "Sayfa1." : "$'O''Brien. Sheet'.";
    const ranges = [`${prefix}$D$8:.$D$8`, `${prefix}$E$9:.$E$9`];
    if (reverse) ranges.reverse();
    const input = fixture(ranges.join("  "), sheetName);
    const bytes = await convert(input, "buffered");
    assert.deepEqual(await convert(input, "command"), bytes);
    const pdf = PdfDocument.load(bytes);
    assert.equal(pdf.pageCount, 1);
    const text = pdf.extractText();
    assert.ok(text.includes("HEADER 1"), text);
    assert.ok(text.includes("FOOTER 1"), text);
    assert.ok(!text.includes("EXCLUDED"), text);
    assert.ok(!text.includes("SELECTED"), text);
  });
}

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };

it("keeps empty print selections beyond the allocated sheet size resolvable", async () => {
  const book = await readOdf(fixture("$'O''Brien. Sheet'.$XFD$70000"), context);
  const name = book.names!.find(name => name.name === "Print_Area")!;
  const position = name.position!;
  const parsed = parseExpression(name.expression, { position, workbook: book });
  assert.ok(parsed.ok && parsed.document.root.kind === "reference");
  const range = localReferenceRange(book, parsed.document.root, position)!;
  assert.deepEqual([range.firstRow, range.lastRow, range.firstColumn, range.lastColumn], [69999, 69999, 16383, 16383]);
  assert.equal(book.sheets[0]!.cells.length, 2, "print ranges do not materialize blank cells");
});

for (const selection of ["'Unclosed.A1", "Missing.A1", ".A1:Missing.B2", ".A1:.A16777217", ".A1 .INVALID", "'file:///outside.ods'#Other.A1"]) {
  it(`rejects unusable ODF print selections without printing excluded cells: ${selection}`, async () => {
    const input = fixture(selection), previous = new TextEncoder().encode("existing PDF");
    const files = new Map([["/input.ods", input], ["/out/input.pdf", previous]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "--outdir", "/out", "/input.ods"], files);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("invalid print range"), result.stderr);
    assert.deepEqual(files.get("/out/input.pdf"), previous);
    assert.deepEqual(files.get("/input.ods"), input);
  });
}
