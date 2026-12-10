import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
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

// LibreOffice core (MPL-2.0), sc/qa/extras/testdocuments/new_cond_format_api.ods,
// revision 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573; SHA256:
// bad48b8185d1b19aef8118706016962a3f5bb69e0f208c722339ef467124be7d.
// XML-parsed controls remove conditional-format containers, then set Sheet2.A1,
// splitting repeated blank cells/rows without changing other coordinates.
for (const name of ["new_cond_format_api", "empty-sheets-no-rules", "empty-sheets-sheet2"]) {
  it(`skips unused ODS tabs and preserves the first-page header/footer: ${name}`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/${name}.ods`, import.meta.url)));
    const bytes = await convert(input, "buffered");
    assert.deepEqual(await convert(input, "command"), bytes);
    const pdf = PdfDocument.load(bytes);
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([pdf.getPage(0).width, pdf.getPage(0).height], [612, 792]);
    const text = pdf.extractText();
    assert.ok(text.includes(name.endsWith("sheet2") ? "Sheet2" : "Sheet1"), text);
    assert.ok(text.includes("Page 1"), text);
    assert.equal(text.includes("ONLY-SHEET2"), name.endsWith("sheet2"));
  });
}

// Controls of empty-sheets-no-rules.ods: add a red style to blank Sheet2.A1
// (splitting repeated rows/cells), or set Sheet2's print range to A1.
// LibreOffice selects Sheet1 unless Sheet2 is populated or is the only sheet.
for (const variant of ["fill", "range", "fill-only", "colored"]) {
  it(`selects the native ODS empty-workbook fallback: ${variant}`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/empty-sheets-${variant}.ods`, import.meta.url)));
    const bytes = await convert(input, "buffered");
    assert.deepEqual(await convert(input, "command"), bytes);
    const pdf = PdfDocument.load(bytes);
    assert.equal(pdf.pageCount, 1);
    const selectedSecond = variant === "fill-only" || variant === "colored";
    const text = pdf.extractText();
    assert.ok(text.includes(selectedSecond ? "Sheet2" : "Sheet1"), text);
    assert.ok(text.includes("Page 1"), text);
    assert.equal(text.includes("COLORED"), variant === "colored");
    assert.equal(pdf.getPage(0).evaluateDisplayList().paths.some(path =>
      path.fillColor?.r === 1 && path.fillColor.g === 0 && path.fillColor.b === 0), selectedSecond);
  });
}

for (const populated of [false, true]) it(`selects ODS content and drawings without selecting blank paint or ranges (populated=${populated})`, async () => {
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"';
  const encode = (text: string) => new TextEncoder().encode(text);
  const input = createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.spreadsheet"),
    "styles.xml": encode(`<office:document-styles ${ns}><office:master-styles><style:master-page style:name="Default"><style:header><text:p><text:sheet-name/> <text:page-number/></text:p></style:header></style:master-page></office:master-styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>
      <style:style style:name="sheet" style:family="table" style:master-page-name="Default"/>
      <style:style style:name="hidden" style:family="table" style:master-page-name="Default"><style:table-properties table:display="false"/></style:style>
      <style:style style:name="fill" style:family="table-cell"><style:table-cell-properties fo:background-color="#00ff00"/></style:style>
      <style:style style:name="border" style:family="table-cell"><style:table-cell-properties fo:border="1pt solid #000000"/></style:style>
      <style:style style:name="shape" style:family="graphic"><style:graphic-properties draw:fill="solid" draw:fill-color="#00ff00"/></style:style>
    </office:automatic-styles><office:body><office:spreadsheet>
      <table:table table:name="Unused" table:style-name="sheet"><table:table-row><table:table-cell/></table:table-row></table:table>
      <table:table table:name="Hidden" table:style-name="hidden"><table:table-row><table:table-cell office:value-type="string"><text:p>SECRET</text:p></table:table-cell></table:table-row></table:table>
      ${["fill", "border"].map(style => `<table:table table:name="${style}" table:style-name="sheet"><table:table-row><table:table-cell table:style-name="${style}"${populated ? ' office:value-type="string"' : ""}>${populated ? "<text:p>SECOND</text:p>" : ""}</table:table-cell></table:table-row></table:table>`).join("")}
      <table:table table:name="Shape" table:style-name="sheet"><table:shapes><draw:ellipse draw:style-name="shape" svg:width="60pt" svg:height="50pt" svg:x="0pt" svg:y="60pt"/></table:shapes></table:table>
      <table:table table:name="Range" table:style-name="sheet" table:print-ranges="Range.A1:Range.B2"><table:table-row><table:table-cell/></table:table-row></table:table>
      <table:table table:name="Visible" table:style-name="sheet"><table:table-row><table:table-cell office:value-type="string"><text:p>VISIBLE</text:p></table:table-cell></table:table-row></table:table>
      <table:table table:name="UnusedLast" table:style-name="sheet"/>
    </office:spreadsheet></office:body></office:document-content>`)
  });
  const bytes = await convert(input, "buffered");
  assert.deepEqual(await convert(input, "command"), bytes);
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, populated ? 4 : 2);
  for (const [index, name] of (populated ? ["fill", "border", "Shape", "Visible"] : ["Shape", "Visible"]).entries())
    assert.ok(pdf.getPage(index).extractText().includes(`${name} ${index + 1}`), pdf.extractText());
  assert.ok(!pdf.extractText().includes("SECRET"));
  if (populated) {
    assert.ok(pdf.getPage(0).evaluateDisplayList().paths.some(path => path.fillColor?.g === 1));
    assert.ok(pdf.getPage(1).evaluateDisplayList().paths.some(path => path.strokeColor));
  }
  assert.equal(pdf.getPage(populated ? 2 : 0).evaluateDisplayList().images.length, 1);
});
