import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeCli, runSofficeFileCli, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
function fixture(): Uint8Array {
  const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0"';
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.spreadsheet"),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>
      <number:currency-style style:name="money"><style:text-properties fo:color="#ff0000"/><number:text>$</number:text><number:number number:decimal-places="2"/></number:currency-style>
      <style:style style:name="red" style:family="table-cell" style:data-style-name="money"/>
    </office:styles><office:automatic-styles><style:page-layout style:name="page"><style:page-layout-properties fo:margin="2cm"/></style:page-layout><style:page-layout style:name="custom"><style:page-layout-properties fo:page-width="700pt" fo:page-height="500pt" fo:margin="2cm"/></style:page-layout></office:automatic-styles>
    <office:master-styles><style:master-page style:name="Default" style:page-layout-name="page"><style:header><text:p><text:sheet-name/></text:p></style:header><style:footer><text:p>Page <text:page-number/></text:p></style:footer></style:master-page><style:master-page style:name="Custom" style:page-layout-name="custom"><style:header><text:p><text:sheet-name/></text:p></style:header></style:master-page></office:master-styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>
      <style:style style:name="sheet" style:family="table" style:master-page-name="Default"/><style:style style:name="custom-sheet" style:family="table" style:master-page-name="Custom"/>
      <style:style style:name="col" style:family="table-column"><style:table-column-properties style:column-width="64pt"/></style:style>
      <style:style style:name="row" style:family="table-row"><style:table-row-properties style:row-height="24pt"/></style:style>
      <style:style style:name="bold" style:family="table-cell"><style:table-cell-properties fo:background-color="#00ff00"/><style:text-properties fo:font-weight="bold"/></style:style>
      <style:style style:name="conditional" style:family="table-cell"><style:map style:condition="cell-content()&lt;0" style:apply-style-name="red"/></style:style>
      <style:style style:name="formula-style" style:family="table-cell"><style:map style:condition="is-true-formula([.E10]=1)" style:base-cell-address="Coordinates.A2" style:apply-style-name="red"/></style:style><style:style style:name="underline" style:family="text"><style:text-properties style:text-underline-style="solid"/></style:style>
    </office:automatic-styles><office:body><office:spreadsheet>
      <table:table table:name="First" table:style-name="sheet"><table:table-column table:style-name="col" table:number-columns-repeated="8"/>
        <table:table-row table:style-name="row"><table:table-cell table:style-name="bold" office:value-type="string"><text:p>Bold</text:p></table:table-cell><table:table-cell table:number-columns-repeated="6"/><table:table-cell office:value-type="string"><text:p>Wide</text:p></table:table-cell></table:table-row>
      </table:table>
      <table:table table:name="Lines" table:style-name="sheet"><table:table-column table:style-name="col" table:number-columns-repeated="4"/>
        <table:table-row table:style-name="row" table:number-rows-repeated="5"><table:table-cell/></table:table-row>
        <table:table-row table:style-name="row"><table:table-cell table:number-columns-repeated="3"/><table:table-cell office:value-type="string"><text:p>Hello,<text:line-break/><text:span text:style-name="underline">Calc!</text:span></text:p></table:table-cell></table:table-row>
      </table:table>
      <table:table table:name="Coordinates" table:style-name="custom-sheet"><table:table-column table:style-name="col" table:number-columns-repeated="5"/>
        <table:table-row table:style-name="row"><table:table-cell table:style-name="conditional" office:value-type="float" office:value="-2"><text:p>stale</text:p></table:table-cell></table:table-row>
        <table:table-row table:style-name="row"><table:table-cell table:style-name="formula-style" table:formula="of:=1+1" office:value-type="float" office:value="999"><text:p>999</text:p></table:table-cell></table:table-row><table:table-row table:style-name="row" table:number-rows-repeated="7"><table:table-cell/></table:table-row>
        <table:table-row table:style-name="row"><table:table-cell table:number-columns-repeated="4"/><table:table-cell office:value-type="float" office:value="1"><text:p>1</text:p></table:table-cell></table:table-row>
      </table:table>
    </office:spreadsheet></office:body></office:document-content>`)
  });
}

it("prints ODS cells at their spreadsheet coordinates through both conversion routes", async () => {
  const bytes = fixture();
  let reference: unknown;
  for (const route of ["bytes", "file"]) {
    const files = new Map([["/formats.ods", bytes]]), filesystem = new MemoryFileSystem();
    await filesystem.writeFile("/formats.ods", bytes);
    const filesystemWithoutWholeFileIO = new Proxy(filesystem, { get(target, key) {
      if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file I/O forbidden"); };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const args = ["--headless", "--convert-to", "pdf", "/formats.ods"];
    let stderr = "";
    const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
      filesystem: filesystemWithoutWholeFileIO, stdout: { async write() {} }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "bytes" ? files.get("/formats.pdf")! : await filesystem.readFile("/formats.pdf"));
    assert.equal(pdf.pageCount, 4, "Wide sheet prints two pages, then the two other sheets");
    const pages = pdf.extractPages();
    assert.deepEqual([pages[3]!.width, pages[3]!.height], [700, 500], "sheet-specific paper dimensions survive export");
    assert.ok(pages[2]!.blocks.some(block => block.lines.some(line => line.text.includes("Lines"))));
    const lines = pages[2]!.blocks.flatMap(block => block.lines);
    const hello = lines.find(line => line.text.includes("Hello,"));
    const calc = lines.find(line => line.text.includes("Calc!"));
    assert.ok(hello && calc, "D6 retains both lines");
    const glyphs = pdf.getPage(2).evaluateDisplayList().glyphs;
    const firstLine = glyphs.find(glyph => glyph.unicode === "H");
    const secondLine = glyphs.find(glyph => glyph.unicode === "!");
    assert.ok(firstLine && secondLine);
    assert.ok(firstLine.baselineY - secondLine.baselineY > 10, "D6 has two painted text baselines");
    const words = (index: number) => pages[index]!.blocks.flatMap(block => block.lines.flatMap(line => line.words));
    const one = words(3).find(word => word.text === "1");
    const negative = words(3).find(word => word.text.includes("2.00"));
    assert.ok(one && negative, "numeric cells use current conditional display formats");
    assert.ok(one.bbox[0] - negative.bbox[0] > 250, "E10 is four columns right of A1");
    assert.ok(negative.bbox[1] - one.bbox[1] > 210, "E10 is nine rows below A1");
    assert.ok(hello.bbox[0] > 240, "D6 remains in the fourth column");
    const bold = pdf.getPage(0).evaluateDisplayList().glyphs.find(glyph => glyph.unicode === "B");
    assert.ok(bold?.fontName?.includes("Bold"));
    const red = pdf.getPage(3).evaluateDisplayList().glyphs.find(glyph => glyph.unicode === "$" && glyph.color.r === 1);
    assert.ok(red && red.color.g === 0 && red.color.b === 0, "conditional number color is painted");
    assert.ok(!pdf.extractText().includes("stale"));
    assert.ok(!pdf.extractText().includes("999"), "formula display is recalculated");
    assert.ok(words(3).some(word => word.text === "$2.00"), "formula-based conditional formatting reads the original E10");
    const layout = pages.map(page => page.blocks.map(block => block.lines));
    if (reference) assert.deepEqual(layout, reference);
    else reference = layout;
  }
});

it("refuses synchronous ODS PDF conversion without replacing the destination", () => {
  const saved = encode("existing"), files = new Map([["/input.ods", fixture()], ["/input.pdf", saved]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.ods"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("asynchronous"));
  assert.equal(files.get("/input.pdf"), saved);
});

it("preserves PDF page filters through both ODS conversion routes", async () => {
  const bytes = fixture(), filesystem = new MemoryFileSystem();
  await filesystem.writeFile("/input.ods", bytes);
  const files = new Map([["/input.ods", bytes]]);
  const args = ["--convert-to", 'pdf:calc_pdf_Export:{"PageRange":"3-4","SelectPdfVersion":15}', "/input.ods"];
  const expected = await runSofficeCli(args, files);
  assert.equal(expected.exitCode, 0, expected.stderr);
  const result = await runSofficeFileCli(args, { filesystem, stdout: { async write() {} }, stderr: { async write() {} } });
  assert.equal(result.exitCode, 0);
  const actual = PdfDocument.load(await filesystem.readFile("/input.pdf"));
  assert.equal(actual.pageCount, 2);
  assert.equal(actual.cos.version, "1.5");
  assert.deepEqual(actual.extractPages(), PdfDocument.load(files.get("/input.pdf")!).extractPages());
});
