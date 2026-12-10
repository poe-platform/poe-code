import assert from "node:assert/strict";
import { it } from "node:test";
import { createOdfWriter, readOdf } from "@poe-code/spreadsheet-format-ods/odf";
import { createEngine, defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { xlsxFormat } from "@poe-code/spreadsheet-format-xlsx";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli } from "./index.js";

function fixture(flags: readonly (string | undefined)[], second = true, styled = true) {
  const encode = (value: string) => new TextEncoder().encode(value);
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.spreadsheet"),
    "styles.xml": encode(`<office:document-styles xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:styles><style:style style:name="sheet" style:family="table" style:master-page-name="Default"/></office:styles><office:master-styles><style:master-page style:name="Default"><style:footer><text:p>Page <text:page-number>1</text:page-number></text:p></style:footer></style:master-page></office:master-styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:spreadsheet>${flags.map((flag, index) => `<table:table table:name="Sheet${index + 1}"${styled ? ' table:style-name="sheet"' : ""}${flag === undefined ? "" : ` table:print="${flag}"`}><table:table-row><table:table-cell${index === 0 || index === 1 && second ? ` office:value-type="string"><text:p>${index === 0 ? "FIRST" : "QA2"}</text:p>` : ">"}</table:table-cell></table:table-row></table:table>`).join("")}</office:spreadsheet></office:body></office:document-content>`)
  });
}

async function convert(input: Uint8Array, format: string, command: boolean) {
  const args = ["--convert-to", format, "--outdir", "/out", "/input.ods"];
  if (!command) {
    const files = new Map([["/input.ods", input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(files.get("/input.ods"), input);
    return files.get(`/out/input.${format}`)!;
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
  return readFuseFile(fs, `/out/input.${format}`);
}

for (const [label, flags, second, markers] of [
  ["only Sheet2", ["false", "true", "false"], true, ["QA2"]],
  ["all false", ["false", "false", "false"], true, ["FIRST", "QA2"]],
  ["both selected", ["true", "true", "false"], true, ["FIRST", "QA2"]],
  ["original empty Sheet2", ["false", "false", "false"], false, ["FIRST"]],
  ["unspecified selection", [undefined, undefined, undefined], true, ["FIRST", "QA2"]]
] as const) for (const styled of [true, false]) it(`prints ${label}, styled=${styled}, with API parity`, async () => {
  const input = fixture(flags, second, styled);
  const bytes = await convert(input, "pdf", false);
  assert.deepEqual(await convert(input, "pdf", true), bytes);
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, markers.length);
  for (const [index, marker] of markers.entries()) {
    const text = pdf.getPage(index).extractText();
    assert.ok(text.includes(marker), text);
    assert.ok(!text.includes(marker === "FIRST" ? "QA2" : "FIRST"), text);
    if (styled) assert.ok(text.includes(`Page ${index + 1}`), text);
  }
});

for (const command of [false, true]) it(`retains excluded sheets in CSV and XLSX, command=${command}`, async () => {
  const input = fixture(["false", "true", "false"]);
  assert.equal(new TextDecoder().decode(await convert(input, "csv", command)), "FIRST\n");
  const output = await convert(input, "xlsx", command);
  const engine = createEngine({ formats: [xlsxFormat] });
  try {
    const book = await engine.readWorkbook({ kind: "stream", filename: "input.xlsx", source: [output] }, {}, { signal: new AbortController().signal });
    assert.deepEqual(book.sheets.map(sheet => sheet.name), ["Sheet1", "Sheet2", "Sheet3"]);
    assert.deepEqual(book.sheets.slice(0, 2).map(sheet => ({ ...sheet.cells[0]!.value })), [
      { kind: "string", value: "FIRST" }, { kind: "string", value: "QA2" }
    ]);
  } finally { await engine.dispose(); }
});

for (const profile of ["strict", "extended"] as const) it(`preserves sheet print flags through ${profile} ODS serialization`, async () => {
  const context: CapabilityContext = { signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
  const book = await readOdf(fixture(["false", "true", undefined]), context);
  const output = await createOdfWriter(profile)(book, [], context);
  const restored = await readOdf(output, context);
  assert.deepEqual(restored.sheets.map(sheet => sheet.view?.odfPrint), ["false", "true", undefined]);
  const pdf = PdfDocument.load(await convert(output, "pdf", false));
  assert.equal(pdf.pageCount, 1);
  assert.ok(pdf.extractText().includes("QA2"));
  assert.ok(!pdf.extractText().includes("FIRST"));
});
