import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { xlsxMetadata } from "./xlsx-parts.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

for (const hidden of [false, true]) it(`prints embedded ODS pie charts at their sheet position (hidden first column: ${hidden})`, async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:chart="urn:oasis:names:tc:opendocument:xmlns:chart:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"';
  const bytes = createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.spreadsheet"),
    "content.xml": encode(`<office:document-content ${namespaces}><office:body><office:spreadsheet><table:table table:name="Data">${hidden ? '<table:table-column table:visibility="collapse"/>' : ""}<table:shapes><draw:frame svg:x="60pt" svg:y="40pt" svg:width="200pt" svg:height="120pt"><draw:object xlink:href="./Object 1"/></draw:frame></table:shapes><table:table-row><table:table-cell office:value-type="float" office:value="1"/></table:table-row><table:table-row><table:table-cell office:value-type="float" office:value="3"/></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`),
    "Object 1/content.xml": encode(`<office:document-content ${namespaces}><office:body><office:chart><chart:chart chart:class="chart:circle" svg:width="200pt" svg:height="120pt"><chart:plot-area svg:x="5pt" svg:y="5pt" svg:width="150pt" svg:height="110pt"><chart:series chart:values-cell-range-address="Data.A1:Data.A2" chart:class="chart:circle"/></chart:plot-area><chart:legend chart:legend-position="end" svg:x="160pt" svg:y="30pt"/></chart:chart></office:chart></office:body></office:document-content>`)
  });
  let reference: Uint8Array | undefined;
  for (const route of ["bytes", "file"]) {
    const files = new Map([["/chart.ods", bytes]]), filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/chart.ods", bytes);
    let stderr = "";
    const result = route === "bytes" ? await runSofficeCli(["--convert-to", "pdf", "/chart.ods"], files)
      : await runSofficeFileCli(["--convert-to", "pdf", "/chart.ods"], { filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "bytes" ? files.get("/chart.pdf")! : await readFuseFile(filesystem, "/chart.pdf"));
    assert.ok(pdf.getPage(0).evaluateDisplayList().images.length > 0, "embedded chart must be painted");
    const picture = pdf.renderPageToPng(0, { scale: 0.5 });
    if (reference) assert.deepEqual(picture, reference);
    reference = picture;
  }
});

it("prints XLSX chart data and positioned cell styles through both APIs", async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  let reference: Uint8Array | undefined;
  for (const variant of ["original", "root-prefix", "local-prefix", "wrong-namespace", "missing-relationship"]) {
    const prefix = variant === "original" || variant === "wrong-namespace" ? "r" : "rel";
    const namespace = variant === "wrong-namespace" ? "urn:unrelated" : "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    const declaration = `xmlns:${prefix}="${namespace}"`;
    const fails = variant === "wrong-namespace" || variant === "missing-relationship";
    const bytes = createStoredZipArchive({
      ...Object.fromEntries(Object.entries(xlsxMetadata("Data")).map(([path, xml]) => [path, encode(xml)])),
      "xl/worksheets/sheet1.xml": encode('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><cols><col min="1" max="4" width="12" customWidth="1"/></cols><sheetData><row r="1"><c r="A1"><v>1</v></c></row><row r="2"><c r="A2"><v>3</v></c></row><row r="4"><c r="D4" s="1"><v>7</v></c></row></sheetData><drawing r:id="drawing"/></worksheet>'),
      "xl/styles.xml": encode('<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="10"/></font><font><sz val="10"/><b/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF00FF00"/></patternFill></fill></fills><borders count="1"><border/></borders><cellXfs count="2"><xf fontId="0" fillId="0" borderId="0" numFmtId="0"/><xf fontId="1" fillId="2" borderId="0" numFmtId="0"/></cellXfs></styleSheet>'),
      "xl/worksheets/_rels/sheet1.xml.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="drawing" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>'),
      "xl/drawings/drawing1.xml": encode(`<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" ${variant === "local-prefix" ? "" : declaration}><xdr:twoCellAnchor><xdr:from><xdr:col>1</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>5</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>4</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>16</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame><a:graphic><a:graphicData><c:chart ${variant === "local-prefix" ? declaration : ""} ${prefix}:id="${variant === "missing-relationship" ? "absent" : "chart"}"/></a:graphicData></a:graphic></xdr:graphicFrame></xdr:twoCellAnchor></xdr:wsDr>`),
      "xl/drawings/_rels/drawing1.xml.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="chart" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/></Relationships>'),
      "xl/charts/chart1.xml": encode('<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:pieChart><c:ser><c:val><c:numRef><c:f>Data!$A$1:$A$2</c:f></c:numRef></c:val></c:ser></c:pieChart></c:plotArea><c:legend/></c:chart></c:chartSpace>')
    });
    for (const route of ["bytes", "file"]) {
      const files = new Map([["/chart.xlsx", bytes]]), filesystem = createMemoryFuseFileSystem();
      await writeFuseFile(filesystem, "/chart.xlsx", bytes);
      const sentinel = encode("existing PDF");
      files.set("/chart.pdf", sentinel);
      await writeFuseFile(filesystem, "/chart.pdf", sentinel);
      let stderr = "";
      const result = route === "bytes" ? await runSofficeCli(["--convert-to", "pdf", "/chart.xlsx"], files)
        : await runSofficeFileCli(["--convert-to", "pdf", "/chart.xlsx"], { filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
      assert.deepEqual(route === "bytes" ? files.get("/chart.xlsx") : await readFuseFile(filesystem, "/chart.xlsx"), bytes);
      if (fails) {
        assert.equal(result.exitCode, 1);
        assert.match("stderr" in result ? result.stderr : stderr, /Missing Calc chart data/);
        assert.deepEqual(route === "bytes" ? files.get("/chart.pdf") : await readFuseFile(filesystem, "/chart.pdf"), sentinel);
        continue;
      }
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const pdf = PdfDocument.load(route === "bytes" ? files.get("/chart.pdf")! : await readFuseFile(filesystem, "/chart.pdf"));
      assert.equal(pdf.pageCount, 1);
      const display = pdf.getPage(0).evaluateDisplayList();
      assert.equal(display.images.length, 1);
      const seven = display.glyphs.find(glyph => glyph.unicode === "7");
      assert.ok(seven?.fontName?.includes("Bold"), "D4 keeps its font style");
      const picture = pdf.renderPageToPng(0, { scale: 0.5 });
      if (reference) assert.deepEqual(picture, reference);
      reference = picture;
    }
  }
});

for (const visibility of ["filter", "collapse"]) it(`excludes ${visibility} rows from the sheet and line chart`, async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const namespaces = 'xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:chart="urn:oasis:names:tc:opendocument:xmlns:chart:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"';
  let reference: Uint8Array | undefined;
  for (const secret of [17, 9999]) for (const route of ["bytes", "file"]) {
    const bytes = createStoredZipArchive({
      mimetype: encode("application/vnd.oasis.opendocument.spreadsheet"),
      "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="col" style:family="table-column"><style:table-column-properties style:column-width="60pt"/></style:style></office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Data"><table:table-column table:number-columns-repeated="3" table:style-name="col"/><table:shapes><draw:frame svg:x="0pt" svg:y="50pt" svg:width="300pt" svg:height="180pt"><draw:object xlink:href="./Object 1"/></draw:frame></table:shapes><table:table-row><table:table-cell office:value-type="string"><text:p>Visible</text:p></table:table-cell><table:table-cell office:value-type="float" office:value="1"/><table:table-cell office:value-type="float" office:value="3"/></table:table-row><table:table-row table:visibility="${visibility}"><table:table-cell office:value-type="string"><text:p>Secret${secret}</text:p></table:table-cell><table:table-cell office:value-type="float" office:value="${secret}"/><table:table-cell office:value-type="float" office:value="${secret}"/></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`),
      "Object 1/content.xml": encode(`<office:document-content ${namespaces}><office:body><office:chart><chart:chart chart:class="chart:line"><chart:plot-area svg:x="10pt" svg:y="10pt" svg:width="210pt" svg:height="150pt"><chart:series chart:values-cell-range-address="Data.B1:Data.C1" chart:label-cell-address="Data.A1"/><chart:series chart:values-cell-range-address="Data.B2:Data.C2" chart:label-cell-address="Data.A2"/></chart:plot-area><chart:legend svg:x="230pt" svg:y="30pt"/></chart:chart></office:chart></office:body></office:document-content>`)
    });
    const files = new Map([["/chart.ods", bytes]]), filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/chart.ods", bytes);
    let stderr = "";
    const result = route === "bytes" ? await runSofficeCli(["--convert-to", "pdf", "/chart.ods"], files)
      : await runSofficeFileCli(["--convert-to", "pdf", "/chart.ods"], { filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "bytes" ? files.get("/chart.pdf")! : await readFuseFile(filesystem, "/chart.pdf"));
    assert.equal(pdf.pageCount, 1);
    assert.ok(pdf.extractText().includes("Visible"));
    assert.ok(!pdf.extractText().includes("Secret"));
    assert.equal(pdf.getPage(0).evaluateDisplayList().images.length, 1, "line chart is painted");
    const picture = pdf.renderPageToPng(0, { scale: 0.5 });
    if (reference) assert.deepEqual(picture, reference, `hidden values cannot affect chart pixels or the sheet (${secret}, ${route})`);
    reference = picture;
  }
});

for (const explicitPaper of [true, false]) it(`prints ODS column charts across Letter pages (explicit dimensions: ${explicitPaper})`, async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:chart="urn:oasis:names:tc:opendocument:xmlns:chart:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"';
  const bytes = createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.spreadsheet"),
    "settings.xml": encode(`<office:document-settings ${namespaces} xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"><office:settings><config:config-item-set config:name="ooo:configuration-settings"><config:config-item config:name="PrinterSetup" config:type="base64Binary">${btoa(`binary-prefix\0JobData 1\nprinter=Canon-860i\nPPDContexData\nPageSize:${explicitPaper ? "A4" : "Letter"}\0\0binary-suffix`)}</config:config-item></config:config-item-set></office:settings></office:document-settings>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:automatic-styles><style:page-layout style:name="page"><style:page-layout-properties ${explicitPaper ? 'fo:page-width="8.5in" fo:page-height="11in"' : ""} fo:margin="0.5in"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="page"/></office:master-styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="sheet" style:family="table" style:master-page-name="Default"/></office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Data" table:style-name="sheet"><table:shapes><draw:frame svg:x="0pt" svg:y="650pt" svg:width="300pt" svg:height="180pt"><draw:object xlink:href="./Object 1"/></draw:frame></table:shapes>${[1, 2, 3].map(value => `<table:table-row><table:table-cell office:value-type="float" office:value="${value}"/></table:table-row>`).join("")}</table:table></office:spreadsheet></office:body></office:document-content>`),
    "Object 1/content.xml": encode(`<office:document-content ${namespaces}><office:body><office:chart><chart:chart chart:class="chart:bar" svg:width="300pt" svg:height="180pt"><chart:title><text:p>Columns</text:p></chart:title><chart:plot-area><chart:series chart:values-cell-range-address="Data.A1:Data.A3" chart:class="chart:bar"/></chart:plot-area></chart:chart></office:chart></office:body></office:document-content>`)
  });
  let reference: Uint8Array | undefined;
  for (const route of ["bytes", "file"]) {
    const files = new Map([["/columns.ods", bytes]]), filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/columns.ods", bytes);
    const args = ["--convert-to", "pdf", "/columns.ods"];
    const result = route === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {
      filesystem:filesystem, stdout: { async write() {} }, stderr: { async write() {} }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "retained conversion");
    const output = route === "bytes" ? files.get("/columns.pdf")! : await readFuseFile(filesystem, "/columns.pdf");
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 2);
    for (let page = 0; page < 2; page++) {
      const display = pdf.getPage(page).evaluateDisplayList();
      assert.deepEqual([display.width, display.height], [612, 792]);
      assert.equal(display.images.length, 1, "chart is clipped into both pages");
      const image = display.images[0]!, pixels = image.decodedRgba!;
      const blueHeights = Array.from({ length: image.width }, (_, x) => {
        let count = 0;
        for (let y = 0; y < image.height; y++) {
          const offset = (y * image.width + x) * 4;
          if (pixels[offset] === 0 && pixels[offset + 1] === 69 && pixels[offset + 2] === 134) count++;
        }
        return count;
      });
      const bars = blueHeights.filter((height, index) => height > 0 && !blueHeights[index - 1]);
      assert.equal(bars.length, 3, "three separate columns retain the series color");
      assert.ok(bars[0]! < bars[1]! && bars[1]! < bars[2]!, "column heights preserve the three values");
    }
    if (reference) assert.deepEqual(output, reference);
    reference = output;
  }
});
