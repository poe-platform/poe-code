import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";
import { xlsxMetadata } from "./xlsx-parts.js";

for (const route of ["bytes", "file"]) it(`prints XLSX hyperlinks with their font and borders (${route})`, async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Hyperlink targets must not be fetched"); });
  let reference: Uint8Array | undefined;
  for (const links of [false, true]) {
    const parts = {
      ...xlsxMetadata("Offering"),
      "xl/worksheets/sheet1.xml": `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><cols><col min="1" max="2" width="25" customWidth="1"/></cols><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Offering</t></is></c><c r="B1" t="inlineStr"><is><t>Value</t></is></c></row><row r="2"><c r="A2" s="1" t="inlineStr"><is><t>Internal link</t></is></c><c r="B2"><v>42</v></c></row><row r="3"><c r="A3" s="1" t="inlineStr"><is><t>External link</t></is></c></row></sheetData>${links ? '<hyperlinks><hyperlink ref="A2" location="Offering!$B$2" tooltip="Jump to value"/><hyperlink ref="A3" r:id="external"/><hyperlink ref="B3" location="Offering!$B$2"/></hyperlinks>' : ""}</worksheet>`,
      "xl/worksheets/_rels/sheet1.xml.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="external" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.invalid/private" TargetMode="External"/></Relationships>',
      "xl/styles.xml": '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><sz val="11"/><name val="Calibri"/><b/><u/><color rgb="FF0000FF"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="2"><border/><border><bottom style="thin"><color rgb="FF0000FF"/></bottom></border></borders><cellXfs count="2"><xf fontId="0" fillId="0" borderId="0" numFmtId="0"/><xf fontId="1" fillId="0" borderId="1" numFmtId="0"/></cellXfs></styleSheet>'
    };
    const bytes = createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.xlsx"];
    let output: Uint8Array;
    if (route === "file") {
      const filesystem = new MemoryFileSystem();
      await filesystem.writeFile("/input.xlsx", bytes);
      let stderr = "";
      const result = await runSofficeFileCli(args, { filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
      assert.equal(result.exitCode, 0, stderr);
      output = await filesystem.readFile("/out/input.pdf");
    } else {
      const files = new Map([["/input.xlsx", bytes]]);
      const result = await runSofficeCli(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get("/out/input.pdf")!;
    }
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const text = pdf.extractText();
    for (const value of ["Offering", "Value", "Internal link", "External link", "42"]) assert.ok(text.includes(value), text);
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.ok(display.glyphs.some(glyph => glyph.unicode === "I" && glyph.fontName?.includes("Bold")), "hyperlink keeps its bold font");
    const picture = pdf.renderPageToPng(0, { scale: 0.5 });
    if (reference) assert.deepEqual(picture, reference, "hyperlink metadata leaves font, color, underline and border painting unchanged");
    reference = picture;
  }
  assert.equal(fetch.mock.callCount(), 0);
});
