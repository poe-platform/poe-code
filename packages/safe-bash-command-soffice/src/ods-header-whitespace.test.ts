import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
function fixture(header: string, footer: string, indentation = "") {
  const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.spreadsheet"),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:automatic-styles><style:page-layout style:name="page"><style:page-layout-properties fo:margin="72pt"/><style:header-style><style:header-footer-properties fo:min-height="60pt"/></style:header-style><style:footer-style><style:header-footer-properties fo:min-height="60pt"/></style:footer-style></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="page"><style:header>${indentation}${header}${indentation}</style:header><style:footer>${indentation}${footer}${indentation}</style:footer></style:master-page></office:master-styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="sheet" style:family="table" style:master-page-name="Default"/></office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Sheet1" table:style-name="sheet"><table:table-row><table:table-cell office:value-type="string"><text:p>Body</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet></office:body></office:document-content>`)
  });
}

async function convert(input: Uint8Array, route: string) {
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.ods"];
  if (route === "buffered") {
    const files = new Map([["/input.ods", input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.ods"), input);
    return PdfDocument.load(files.get("/out/input.pdf")!);
  }
  const filesystem = new MemoryFileSystem();
  await filesystem.writeFile("/input.ods", input);
  let stderr = "";
  const result = await runSofficeFileCli(args, { filesystem, stdout: { async write() {} },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } } });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await filesystem.readFile("/input.ods"), input);
  return PdfDocument.load(await filesystem.readFile("/out/input.pdf"));
}

for (const route of ["buffered", "retained"]) {
  it(`ignores ODS header/footer container indentation (${route})`, async () => {
    const header = "<text:p><text:sheet-name>???</text:sheet-name></text:p>";
    const footer = "<text:p>Page <text:page-number>99</text:page-number></text:p>";
    const compact = await convert(fixture(header, footer), route);
    const indented = await convert(fixture(header, footer, "\n    "), route);
    assert.equal(indented.pageCount, 1);
    assert.deepEqual(indented.extractPages(), compact.extractPages());
    assert.ok(indented.extractText().includes("Sheet1"));
    assert.ok(indented.extractText().includes("Page 1"));
    assert.ok(!indented.extractText().includes("???"));
  });

  it(`preserves ODS spaces, spans, fields and paragraph/line breaks (${route})`, async () => {
    const pdf = await convert(fixture(`<style:region-left>
      <text:p><text:s text:c="2"/>A<text:s text:c="3"/><text:span>B<text:s/></text:span></text:p>
      <text:p/>
      <text:p><text:span>C<text:line-break/>D</text:span></text:p>
    </style:region-left><style:region-center>
      <text:p>  Sheet\n <text:span>  <text:sheet-name>???</text:sheet-name>  </text:span>  end  </text:p>
    </style:region-center>`, `<text:p>Page <text:span><text:page-number/> of <text:page-count/></text:span></text:p>
      <text:p>End</text:p>`, "\n    "), route);
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    const header = glyphs.filter(glyph => glyph.baselineY > page.height - 132);
    assert.equal(header.map(glyph => glyph.unicode).join(""), "  A   B CDSheet Sheet1 end");
    const a = header.find(glyph => glyph.unicode === "A")!;
    const c = header.find(glyph => glyph.unicode === "C")!;
    const d = header.find(glyph => glyph.unicode === "D")!;
    assert.ok(a.baselineY > c.baselineY && c.baselineY > d.baselineY);
    assert.ok(Math.abs(a.baselineY - c.baselineY - 2 * (c.baselineY - d.baselineY)) < 0.001,
      "empty paragraphs retain one line of vertical space");
    assert.equal(c.matrix[4], d.matrix[4], "left-aligned lines share their origin");
    const footer = glyphs.filter(glyph => glyph.baselineY < 100);
    assert.equal(footer.map(glyph => glyph.unicode).join(""), "Page 1 of 1End");
    assert.ok(footer[0]!.baselineY > footer.at(-1)!.baselineY);
  });
}
