import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
function fixture(header: string, footer: string, indentation = "", properties = 'fo:min-height="60pt"', rows = 1) {
  const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  return createStoredZipArchive({
    mimetype: encode("application/vnd.oasis.opendocument.spreadsheet"),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:automatic-styles><style:style style:name="Title" style:family="text"><style:text-properties fo:font-family="Arial" fo:font-weight="bold" fo:font-size="14pt"/></style:style><style:page-layout style:name="page"><style:page-layout-properties fo:margin="72pt" fo:page-width="8.5in" fo:page-height="11in"/><style:header-style><style:header-footer-properties ${properties}/></style:header-style><style:footer-style><style:header-footer-properties ${properties}/></style:footer-style></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="page"><style:header>${indentation}${header}${indentation}</style:header><style:footer>${indentation}${footer}${indentation}</style:footer></style:master-page></office:master-styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="sheet" style:family="table" style:master-page-name="Default"/></office:automatic-styles><office:body><office:spreadsheet><table:table table:name="Sheet1" table:style-name="sheet">${Array.from({ length: rows }, () => `<table:table-row><table:table-cell office:value-type="string"><text:p>Body</text:p></table:table-cell></table:table-row>`).join("")}</table:table></office:spreadsheet></office:body></office:document-content>`)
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
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/input.ods", input);
  let stderr = "";
  const result = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs:filesystem,
    ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } } });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(filesystem, "/input.ods"), input);
  return PdfDocument.load(await readFuseFile(filesystem, "/out/input.pdf"));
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

for (const route of ["buffered", "retained"]) for (const region of ["", "left", "center", "right"]) {
  it(`reserves multiline ODS header and footer space (${route}, ${region || "direct"})`, async () => {
    const wrap = (text: string) => region ? `<style:region-${region}>${text}</style:region-${region}>` : text;
    const lines = Array.from({ length: 8 }, (_, index) => `<text:p>H${index}</text:p>`).join("");
    const properties = 'fo:min-height="21.3pt" fo:margin-bottom="7pt" fo:margin-top="7pt"';
    const control = await convert(fixture(wrap("<text:p>H0</text:p>"), "<text:p>F</text:p>", "", properties), route);
    const multi = await convert(fixture(wrap(lines), "<text:p>F<text:line-break/>G</text:p>", "", properties), route);
    const glyphs = multi.getPage(0).evaluateDisplayList().glyphs;
    const body = glyphs.find(glyph => glyph.unicode === "B")!;
    const header = glyphs.filter(glyph => glyph.unicode === "H");
    assert.equal(header.length, 8);
    assert.ok(header.at(-1)!.baselineY - body.baselineY > 10, "worksheet starts below the complete header and gap");
    const controlBody = control.getPage(0).evaluateDisplayList().glyphs.find(glyph => glyph.unicode === "B")!;
    const noGap = await convert(fixture(wrap("<text:p>H0</text:p>"), "<text:p>F</text:p>", "", 'fo:min-height="21.3pt"'), route);
    assert.equal(controlBody.baselineY, noGap.getPage(0).evaluateDisplayList().glyphs.find(glyph => glyph.unicode === "B")!.baselineY,
      "minimum height already includes the gap when a single line fits");
    assert.ok(controlBody.baselineY - body.baselineY > 60, "multiline content expands the reserved height");
    const breaks = await convert(fixture(wrap(`<text:p>${Array.from({ length: 8 }, (_, index) => `H${index}`).join("<text:line-break/>")}</text:p>`),
      "<text:p>F<text:line-break/>G</text:p>", "", properties), route);
    assert.deepEqual(breaks.extractPages(), multi.extractPages(), "explicit breaks reserve the same space as paragraphs");
    assert.equal(multi.pageCount, 1);
    const footer = glyphs.filter(glyph => glyph.unicode === "F" || glyph.unicode === "G");
    assert.ok(footer[0]!.baselineY > footer[1]!.baselineY);
  });
}

it("honors ODS minimum/fixed heights and dynamic header spacing", async () => {
  const lines = "<text:p>H<text:line-break/>H<text:line-break/>H</text:p>";
  const position = async (header: string, properties: string) => {
    const pdf = await convert(fixture(header, "", "", properties), "buffered");
    return pdf.getPage(0).evaluateDisplayList().glyphs.find(glyph => glyph.unicode === "B")!.baselineY;
  };
  const minimum = await position("<text:p>H</text:p>", 'fo:min-height="60pt"');
  assert.equal(await position(lines, 'fo:min-height="60pt"'), minimum);
  assert.equal(await position(lines, 'svg:height="60pt"'), minimum);
  assert.equal(await position(lines, 'svg:height="21.3pt"'), await position("<text:p>H</text:p>", 'svg:height="21.3pt"'));
  for (const height of ['fo:min-height="0pt"', 'svg:height="21.3pt"']) {
    const withoutGap = await position("<text:p>H</text:p>", height);
    const withGap = await position("<text:p>H</text:p>", `${height} fo:margin-bottom="7pt"`);
    assert.ok(Math.abs(withoutGap - withGap - 7) < 0.001, "gap remains outside rendered or fixed height");
  }
  const gap = await position(lines, 'fo:min-height="21.3pt" fo:margin-bottom="20pt"');
  const dynamic = await position(lines, 'fo:min-height="21.3pt" fo:margin-bottom="20pt" style:dynamic-spacing="true"');
  assert.ok(dynamic > gap + 10, "dynamic spacing absorbs header growth into the gap");
  assert.ok(Math.abs(dynamic - await position("<text:p>H</text:p>", 'fo:min-height="21.3pt" fo:margin-bottom="20pt" style:dynamic-spacing="true"')) < 0.001);
});

for (const route of ["buffered", "retained"]) it(`paginates worksheet rows above an expanded footer (${route})`, async () => {
  const footer = Array.from({ length: 8 }, () => "<text:p>Footer</text:p>").join("");
  const pdf = await convert(fixture("<text:p>Header</text:p>", footer, "", 'fo:min-height="21.3pt" fo:margin-top="7pt"', 70), route);
  assert.ok(pdf.pageCount > 1);
  for (let index = 0; index < pdf.pageCount; index++) {
    const glyphs = pdf.getPage(index).evaluateDisplayList().glyphs;
    const bodies = glyphs.filter(glyph => glyph.unicode === "B");
    const footers = glyphs.filter(glyph => glyph.unicode === "F");
    assert.equal(footers.length, 8);
    assert.ok(Math.min(...bodies.map(glyph => glyph.baselineY)) > Math.max(...footers.map(glyph => glyph.baselineY)) + 10);
  }
});

for (const route of ["buffered", "retained"]) {
  it(`preserves styled ODS header spans through Calc projection (${route})`, async () => {
    const pdf = await convert(fixture('<text:p><text:span text:style-name="Title">Title<text:line-break/>Suite</text:span></text:p>', '', '', 'fo:min-height="0pt" fo:margin-bottom="7pt"'), route);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const title = glyphs.find(glyph => glyph.unicode === "T")!;
    const suite = glyphs.find(glyph => glyph.unicode === "S")!;
    const body = glyphs.find(glyph => glyph.unicode === "B")!;
    assert.equal(title.fontSize, 14);
    assert.ok(title.fontName?.includes("Bold"));
    assert.equal(suite.fontSize, 14);
    assert.ok(title.baselineY - suite.baselineY >= 14);
    assert.ok(suite.baselineY - body.baselineY > 14);
  });
}
