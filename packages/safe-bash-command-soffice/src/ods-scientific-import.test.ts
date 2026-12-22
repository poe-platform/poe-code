import { it } from "node:test";
import assert from "node:assert/strict";
import { runSofficeCli, createStoredZipArchive } from "./index.js";
import { PdfDocument } from "@poe-code/pdf-ast";
import * as XLSX from "@e965/xlsx";

// Reduced from LibreOffice tdf153993-Exponent-lower-case.ods.
const cases = [
  [true, true, 314159.265358979, "3.141 593 e+ 5"],
  [false, true, 314159.265358979, "3.141 593 E+ 5"],
  [true, false, 314159.265358979, "3.141593e+5"],
  [false, false, 314159.265358979, "3.141593E+5"],
  [true, true, -0.0000314159265358979, "-3.141 593 e- 5"]
] as const;
for (const [lowercase, spaces, value, expected] of cases) it(`exports ODS scientific display ${expected}`, async () => {
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:number="urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:of="urn:oasis:names:tc:opendocument:xmlns:of:1.2" xmlns:loext="urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0"';
  const encode = (text: string) => new TextEncoder().encode(text);
  const input = createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>
      <number:number-style style:name="N"><number:scientific-number number:decimal-places="6" number:min-integer-digits="1" number:min-exponent-digits="1" number:forced-exponent-sign="true" loext:exponent-lowercase="${lowercase}">${spaces ? [-4, -7, -8].map(position => `<number:embedded-text number:position="${position}"> </number:embedded-text>`).join("") : ""}</number:scientific-number></number:number-style>
      <style:style style:name="cell" style:family="table-cell" style:data-style-name="N"/>
    </office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="column" style:family="table-column"><style:table-column-properties style:column-width="2in"/></style:style></office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Sheet1">
      <table:table-column table:style-name="column" table:default-cell-style-name="cell"/><table:table-row>
      <table:table-cell office:value-type="float" office:value="${value}" ${value > 0 ? 'table:formula="of:=PI()*100000"' : ""}><text:p>stale display</text:p></table:table-cell>
      </table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`)
  });
  for (const target of ["pdf", "html", "csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,true", "csv", "xlsx"]) {
    const files = new Map([["/input.ods", input]]);
    const result = await runSofficeCli(["--headless", "--convert-to", target, "/input.ods"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = files.get("/input." + target.split(":")[0])!;
    if (target === "pdf") {
      const text = PdfDocument.load(output).extractText();
      assert.ok(text.includes(expected), text);
    } else if (target === "xlsx") {
      const sheet = XLSX.read(output, { type: "array", cellNF: true }).Sheets.Sheet1!;
      assert.equal(sheet.A1!.v, value > 0 ? Math.PI * 100000 : value);
      if (expected.includes(" ")) assert.ok(sheet.A1!.z?.includes('" "'));
      if (value > 0) assert.equal(sheet.A1!.f, "PI()*100000");
    } else if (target === "csv") assert.equal(new TextDecoder().decode(output).trim(), String(value));
    else assert.ok(new TextDecoder().decode(output).includes(expected));
    assert.deepEqual(files.get("/input.ods"), input);
  }
});
