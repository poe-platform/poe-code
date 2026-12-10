import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli } from "./index.js";

function fixture(text: string): Uint8Array {
  return createStoredZipArchive({ "content.xml": new TextEncoder().encode(`<office:document-content
    xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
    xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"
    xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0">
    <office:automatic-styles>
      <style:style style:name="col" style:family="table-column"><style:table-column-properties style:column-width="48pt"/></style:style>
      <style:style style:name="row" style:family="table-row"><style:table-row-properties style:row-height="0.453cm" style:use-optimal-row-height="true"/></style:style>
      <style:style style:name="cell" style:family="table-cell"><style:table-cell-properties fo:wrap-option="wrap"/><style:text-properties fo:font-family="Times New Roman" fo:font-size="10pt" fo:font-weight="bold"/></style:style>
    </office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Data">
      <table:table-column table:style-name="col" table:number-columns-repeated="3"/>
      <table:table-row table:style-name="row">${[text, "Denominator", "Quotient"].map(value => `<table:table-cell table:style-name="cell" office:value-type="string"><text:p>${value}</text:p></table:table-cell>`).join("")}</table:table-row>
      <table:table-row><table:table-cell office:value-type="float" office:value="5"/></table:table-row>
    </table:table></office:spreadsheet></office:body></office:document-content>`) });
}

async function convert(input: Uint8Array, command: boolean, format = "pdf") {
  const files = new Map([["/input.ods", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.ods", input);
  const args = ["--headless", "--convert-to", format, "/input.ods"];
  const result = command ? await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
  }) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "");
  assert.deepEqual(command ? await readFuseFile(fs, "/input.ods") : files.get("/input.ods"), input);
  return command ? readFuseFile(fs, `/input.${format}`) : files.get(`/input.${format}`)!;
}

it("keeps wrapped ODS trailing NBSPs out of row height and painting in both APIs", async () => {
  const text = "Numerator" + "\u00a0".repeat(5) + " ";
  let reference: Uint8Array | undefined;
  for (const command of [false, true]) {
    const input = fixture(text), output = await convert(input, command);
    const pdf = PdfDocument.load(output), control = PdfDocument.load(await convert(fixture("Numerator"), command));
    const layout = (doc: PdfDocument) => doc.getPage(0).evaluateDisplayList().glyphs.map(glyph => [glyph.unicode, glyph.baselineY, glyph.bbox]);
    assert.deepEqual(layout(pdf), layout(control));
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.find(glyph => glyph.unicode === "N")!.baselineY, glyphs.find(glyph => glyph.unicode === "D")!.baselineY);
    assert.ok(new TextDecoder().decode(await convert(input, command, "csv")).includes(text), "CSV keeps trailing NBSP data");
    if (reference) assert.deepEqual(output, reference);
    reference = output;
  }
});

it("preserves explicit blank lines in wrapped ODS cells", async () => {
  const plain = PdfDocument.load(await convert(fixture("Numerator"), false));
  const multiline = PdfDocument.load(await convert(fixture("Numerator<text:line-break/><text:line-break/>"), false));
  const baseline = (pdf: PdfDocument) => pdf.getPage(0).evaluateDisplayList().glyphs.find(glyph => glyph.unicode === "5")!.baselineY;
  assert.ok(baseline(plain) - baseline(multiline) > 10, "two explicit blank lines still enlarge the row");
});
