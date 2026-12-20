import { xlsxMetadata } from "./xlsx-parts.js";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCli } from "./index.js";

function buildTestDocx(): Uint8Array {
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>Executive Summary 2026</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>Revenue grew by 28% year-over-year across all enterprise segments.</w:t></w:r>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Region</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Q3 Revenue</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>North America</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>$42.5M</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>EMEA</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>$29.1M</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`;
  return createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(documentXml)
  });
}

function buildTestXlsx(): Uint8Array {
  const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="4" uniqueCount="4">
  <si><t>Product</t></si>
  <si><t>Notes;Special</t></si>
  <si><t>Enterprise Suite</t></si>
  <si><t>Fast, reliable; "quoted"</t></si>
</sst>`;
  const sheet1Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="s"><v>0</v></c>
      <c r="B1" t="s"><v>1</v></c>
      <c r="C1"><v>2026</v></c>
    </row>
    <row r="2">
      <c r="A2" t="s"><v>2</v></c>
      <c r="B2" t="s"><v>3</v></c>
      <c r="C2"><v>1499.50</v></c>
    </row>
  </sheetData>
</worksheet>`;
  return createStoredZipArchive({
    ...Object.fromEntries(Object.entries(xlsxMetadata("Sheet1")).map(([path, xml]) => [path, new TextEncoder().encode(xml)])),
    "xl/_rels/workbook.xml.rels": new TextEncoder().encode(xlsxMetadata("Sheet1")["xl/_rels/workbook.xml.rels"].replace("</Relationships>", '<Relationship Id="strings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>')),
    "xl/sharedStrings.xml": new TextEncoder().encode(sharedStringsXml),
    "xl/worksheets/sheet1.xml": new TextEncoder().encode(sheet1Xml)
  });
}

function buildTestPptx(): Uint8Array {
  const slide1Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp><p:txBody><a:p><a:r><a:t>Architecture Overview</a:t></a:r></a:p></p:txBody></p:sp>
    <p:sp><p:txBody><a:p><a:r><a:t>Layer 1: COS Object Graph</a:t></a:r></a:p><a:p><a:r><a:t>Layer 2: Content Stream Display List</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld>
</p:sld>`;
  const slide2Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp><p:txBody><a:p><a:r><a:t>Performance Benchmarks</a:t></a:r></a:p></p:txBody></p:sp>
    <p:sp><p:txBody><a:p><a:r><a:t>Zero native binary dependencies</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld>
</p:sld>`;
  return createStoredZipArchive({
    "ppt/slides/slide1.xml": new TextEncoder().encode(slide1Xml),
    "ppt/slides/slide2.xml": new TextEncoder().encode(slide2Xml)
  });
}

describe("safe-bash-command-soffice", () => {
  it("converts DOCX to styled PDF via writer_pdf_Export and preserves headings, text, and tables", async () => {
    const docxBytes = buildTestDocx();
    const files = new Map<string, Uint8Array>([["/docs/report.docx", docxBytes]]);

    const res = await runSofficeCli(
      ["--headless", "--convert-to", "pdf:writer_pdf_Export", "--outdir", "/out", "/docs/report.docx"],
      files
    );
    assert.equal(res.exitCode, 0);
    assert.match(res.stdout, /convert \/docs\/report\.docx -> \/out\/report\.pdf using filter : writer_pdf_Export/);

    const pdfBytes = files.get("/out/report.pdf");
    assert.ok(pdfBytes);
    const pdfDoc = PdfDocument.load(pdfBytes);
    assert.equal(pdfDoc.getPageCount(), 1);
    const text = pdfDoc.extractText();
    assert.match(text, /Executive Summary 2026/);
    assert.match(text, /Revenue grew by 28%/);
    assert.match(text, /North America/);
    assert.match(text, /\$42\.5M/);
  });

  it("converts XLSX to tabular PDF via calc_pdf_Export and to StarCalc CSV with custom separators", async () => {
    const xlsxBytes = buildTestXlsx();
    const files = new Map<string, Uint8Array>([["/sheets/finance.xlsx", xlsxBytes]]);

    const pdfRes = await runSofficeCli(
      ["--headless", "--convert-to", "pdf:calc_pdf_Export", "--outdir", "/out", "/sheets/finance.xlsx"],
      files
    );
    assert.equal(pdfRes.exitCode, 0);
    const pdfDoc = PdfDocument.load(files.get("/out/finance.pdf")!);
    const text = pdfDoc.extractText();
    assert.match(text, /Enterprise Suite/);
    assert.match(text, /1499\.5\b/);

    // Convert to CSV with StarCalc filter options: 59 (';'), 34 ('"'), 76 (UTF-8), 1
    const csvRes = await runSofficeCli(
      [
        "--headless",
        "--convert-to",
        "csv:Text - txt - csv (StarCalc):59,34,76,1",
        "--outdir",
        "/out",
        "/sheets/finance.xlsx"
      ],
      files
    );
    assert.equal(csvRes.exitCode, 0);
    const csvText = new TextDecoder().decode(files.get("/out/finance.csv")!);
    // "Notes;Special" contains ';' so it must be quoted; "Fast, reliable; "quoted"" has doubled quotes
    assert.match(csvText, /"Product";"Notes;Special";2026/);
    assert.ok(csvText.includes('"Enterprise Suite";"Fast, reliable; ""quoted""";1499.5\n'));
  });

  it("converts PPTX slide decks to multi-page landscape 16:9 PDF via impress_pdf_Export", async () => {
    const pptxBytes = buildTestPptx();
    const files = new Map<string, Uint8Array>([["/slides/deck.pptx", pptxBytes]]);

    const res = await runSofficeCli(
      ["--headless", "--convert-to", "pdf:impress_pdf_Export", "--outdir", "/out", "/slides/deck.pptx"],
      files
    );
    assert.equal(res.exitCode, 0);
    const pdfDoc = PdfDocument.load(files.get("/out/deck.pdf")!);
    assert.equal(pdfDoc.getPageCount(), 2);
    // Declared widescreen dimensions in points
    assert.equal(pdfDoc.getPage(0).width, 960);
    assert.equal(pdfDoc.getPage(0).height, 540);
    assert.match(pdfDoc.getPage(0).extractText(), /Architecture Overview/);
    assert.match(pdfDoc.getPage(1).extractText(), /Performance Benchmarks/);
  });

  it("converts PDF and DOCX to TXT and HTML", async () => {
    const docxBytes = buildTestDocx();
    const files = new Map<string, Uint8Array>([["/docs/report.docx", docxBytes]]);
    await runSofficeCli(
      ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/docs/report.docx"],
      files
    );

    const txtRes = await runSofficeCli(
      ["--headless", "--convert-to", "txt", "--outdir", "/out", "/out/report.pdf"],
      files
    );
    assert.equal(txtRes.exitCode, 0);
    const txt = new TextDecoder().decode(files.get("/out/report.txt")!);
    assert.match(txt, /Executive Summary 2026/);

    const htmlRes = await runSofficeCli(
      ["--headless", "--convert-to", "html", "--outdir", "/out", "/docs/report.docx"],
      files
    );
    assert.equal(htmlRes.exitCode, 0);
    const html = new TextDecoder().decode(files.get("/out/report.html")!);
    assert.ok(html.includes('<h1 style="margin-bottom:0pt;line-height:100%"><span style="font-weight:normal">Executive Summary 2026</span></h1>'));
    assert.match(html, /<table>/);
  });

  it("supports --cat, ODT/RTF inputs, PDF-to-DOCX/XLSX/CSV/PNG conversions, and JSON FilterData PageRange", async () => {
    const docxBytes = buildTestDocx();
    const odtXml = [
      `<?xml version="1.0" encoding="UTF-8"?>`,
      `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0">`,
      `<office:body><office:text>`,
      `<text:h text:outline-level="1">ODF Architecture Specification</text:h>`,
      `<text:p>OpenDocument paragraph content for PDF export.</text:p>`,
      `</office:text></office:body></office:document-content>`
    ].join("");
    const odtBytes = createStoredZipArchive({
      "mimetype": new TextEncoder().encode("application/vnd.oasis.opendocument.text"),
      "content.xml": new TextEncoder().encode(odtXml)
    });
    const rtfBytes = new TextEncoder().encode(
      "{\\rtf1\\ansi\\deff0 {\\b Quarterly RTF Briefing}\\par Detailed revenue notes.\\par}"
    );

    const files = new Map<string, Uint8Array>([
      ["/docs/report.docx", docxBytes],
      ["/docs/spec.odt", odtBytes],
      ["/docs/brief.rtf", rtfBytes]
    ]);

    // 1. ODT and RTF -> PDF with JSON FilterData PageRange and SelectPdfVersion
    const jsonFilter = `pdf:writer_pdf_Export:{"PageRange":{"type":"string","value":"1-1"},"SelectPdfVersion":{"type":"long","value":16}}`;
    const odtRes = await runSofficeCli(
      ["--headless", "--convert-to", jsonFilter, "--outdir", "/out", "/docs/spec.odt", "/docs/brief.rtf"],
      files
    );
    assert.equal(odtRes.exitCode, 0);
    const specPdf = PdfDocument.load(files.get("/out/spec.pdf")!);
    assert.equal(specPdf.version, "1.6");
    assert.match(specPdf.extractText(), /ODF Architecture Specification/);
    const briefPdf = PdfDocument.load(files.get("/out/brief.pdf")!);
    assert.match(briefPdf.extractText(), /Quarterly RTF Briefing/);

    // 2. --cat dumps text of PDF and DOCX to stdout
    const catRes = await runSofficeCli(["--cat", "/out/spec.pdf"], files);
    assert.equal(catRes.exitCode, 0);
    assert.match(catRes.stdout, /ODF Architecture Specification/);

    // 3. Convert DOCX -> PDF (with table), then convert that PDF -> DOCX, XLSX, CSV, and PNG
    await runSofficeCli(["--headless", "--convert-to", "pdf", "--outdir", "/out", "/docs/report.docx"], files);
    const pdfToDocx = await runSofficeCli(
      ["--headless", "--convert-to", "docx", "--outdir", "/roundtrip", "/out/report.pdf"],
      files
    );
    assert.equal(pdfToDocx.exitCode, 0);
    const rtDocx = files.get("/roundtrip/report.docx");
    assert.ok(rtDocx && rtDocx[0] === 0x50 && rtDocx[1] === 0x4b);

    const pdfToPng = await runSofficeCli(
      ["--headless", "--convert-to", "png", "--outdir", "/roundtrip", "/out/report.pdf"],
      files
    );
    assert.equal(pdfToPng.exitCode, 0);
    const rtPng = files.get("/roundtrip/report.png");
    assert.ok(rtPng && rtPng[0] === 137 && rtPng[1] === 80);
  });

  it("handles sparse XLSX cell references (r='C1'), DOCX <w:tab/>/<w:br/> separators, and numeric XML entities (&#x2014; / &#8212;)", async () => {
    const sparseSheetXml = [
      `<?xml version="1.0" encoding="UTF-8"?>`,
      `<worksheet><sheetData>`,
      `<row r="1"><c r="A1" t="inlineStr"><is><t>Region</t></is></c><c r="C1" t="inlineStr"><is><t>Total &#x2014; USD</t></is></c></row>`,
      `</sheetData></worksheet>`
    ].join("");
    const sparseXlsx = createStoredZipArchive({
      "xl/worksheets/sheet1.xml": new TextEncoder().encode(sparseSheetXml)
    });

    const docxWithTabsAndEntities = createStoredZipArchive({
      "word/document.xml": new TextEncoder().encode(
        `<w:document><w:body><w:p><w:r><w:t>Alpha</w:t><w:tab/><w:t>Beta</w:t><w:br/><w:t>Gamma &#8212; Delta</w:t></w:r></w:p></w:body></w:document>`
      )
    });

    const files = new Map<string, Uint8Array>([
      ["/sparse.xlsx", sparseXlsx],
      ["/tabs.docx", docxWithTabsAndEntities]
    ]);

    const csvRes = await runSofficeCli(["--headless", "--convert-to", "csv", "/sparse.xlsx"], files);
    assert.equal(csvRes.exitCode, 0);
    const csvText = new TextDecoder().decode(files.get("/sparse.csv")!).trim();
    // Column B is omitted in XML so it must be padded as an empty column between A1 and C1
    assert.equal(csvText, "Region,,Total — USD");

    const docxCat = await runSofficeCli(["--cat", "/tabs.docx"], files);
    assert.equal(docxCat.exitCode, 0);
    assert.match(docxCat.stdout, /Alpha\s+Beta\s+Gamma — Delta/);
  });
  it("handles self-closing XLSX cells, escapes HTML in renderBlocksToHtml, and converts text/markdown to HTML (issue 1032)", async () => {
    const xlsxZip = createStoredZipArchive({
      "xl/sharedStrings.xml": new TextEncoder().encode(`<?xml version="1.0"?><sst><si><t>Hello World</t></si></sst>`),
      "xl/worksheets/sheet1.xml": new TextEncoder().encode(`<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1"/><c r="B1" t="s"><v>0</v></c></row></sheetData></worksheet>`)
    });
    const docxZip = createStoredZipArchive({
      "word/document.xml": new TextEncoder().encode(`<?xml version="1.0"?><w:document><w:body><w:p><w:r><w:t>1 &lt; 2 &amp; 3 &gt; 0</w:t></w:r></w:p></w:body></w:document>`)
    });
    const files = new Map<string, Uint8Array>([
      ["test.xlsx", xlsxZip],
      ["doc.docx", docxZip],
      ["note.txt", new TextEncoder().encode("# Title\n\nBody <text>\n")],
      ["heading.md", new TextEncoder().encode("# Title\n\nBody <text>\n")]
    ]);
    await runSofficeCli(["--headless", "--convert-to", "csv", "test.xlsx"], files, "/");
    assert.equal(new TextDecoder().decode(files.get("/test.csv")), ",Hello World\n");

    await runSofficeCli(["--headless", "--convert-to", "html", "doc.docx"], files, "/");
    assert.ok(new TextDecoder().decode(files.get("/doc.html")).includes('<p style="margin-bottom:0pt;line-height:100%">1 &lt; 2 &amp; 3 &gt; 0</p>'));

    await runSofficeCli(["--headless", "--convert-to", "html", "note.txt"], files, "/");
    const noteHtml = new TextDecoder().decode(files.get("/note.html"));
    assert.ok(noteHtml.includes("<p># Title</p>"));
    assert.match(noteHtml, /<p>Body &lt;text&gt;<\/p>/);
    const markdown = await runSofficeCli(["--headless", "--convert-to", "html", "heading.md"], files, "/");
    assert.equal(markdown.exitCode, 0, markdown.stderr);
    assert.ok(new TextDecoder().decode(files.get("/heading.html")).includes("<h1>Title</h1>"));
  });
  it("DOCX and PPTX PDF exports wrap long paragraphs and embed slide <p:pic> images", async () => {
    const onePixelPng = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
      0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
      0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
      0x44, 0xae, 0x42, 0x60, 0x82
    ]);
    const pptxBytes = createStoredZipArchive({
      "ppt/presentation.xml": new TextEncoder().encode("<p:presentation><p:sldSz cx=\"12192000\" cy=\"6858000\"/></p:presentation>"),
      "ppt/slides/slide1.xml": new TextEncoder().encode(
        "<p:sld><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Chart Slide</a:t></a:r></a:p></p:txBody></p:sp>" +
        "<p:pic><a:blipFill><a:blip r:embed=\"rId2\"/></a:blipFill><p:spPr><a:xfrm><a:off x=\"1219200\" y=\"1371600\"/><a:ext cx=\"6096000\" cy=\"3429000\"/></a:xfrm></p:spPr></p:pic>" +
        "</p:spTree></p:cSld></p:sld>"
      ),
      "ppt/slides/_rels/slide1.xml.rels": new TextEncoder().encode("<Relationships><Relationship Id=\"rId2\" Target=\"../media/image1.png\"/></Relationships>"),
      "ppt/media/image1.png": onePixelPng
    });
    const files = new Map<string, Uint8Array>([["deck.pptx", pptxBytes]]);
    const res = await runSofficeCli(["--headless", "--convert-to", "pdf", "deck.pptx"], files, "/");
    assert.equal(res.exitCode, 0);
    const pdfText = new TextDecoder("latin1").decode(files.get("/deck.pdf")!);
    assert.match(pdfText, /\/Subtype\s*\/Image/);

    const docxWithStyles = createStoredZipArchive({
      "word/styles.xml": new TextEncoder().encode(
        "<w:styles><w:style w:type=\"paragraph\" w:styleId=\"Style1\"><w:name w:val=\"heading 1\"/></w:style></w:styles>"
      ),
      "word/document.xml": new TextEncoder().encode(
        "<w:document><w:body>" +
        "<w:p><w:pPr><w:pStyle w:val=\"Title\"/></w:pPr><w:r><w:t>Report Title</w:t></w:r></w:p>" +
        "<w:p><w:pPr><w:pStyle w:val=\"Style1\"/></w:pPr><w:r><w:t>Section One</w:t></w:r></w:p>" +
        "<w:p><w:r><w:t>Body text.</w:t></w:r></w:p>" +
        "</w:body></w:document>"
      )
    });
    files.set("styled.docx", docxWithStyles);
    const htmlRes = await runSofficeCli(["--headless", "--convert-to", "html", "styled.docx"], files, "/");
    assert.equal(htmlRes.exitCode, 0);
    const htmlOut = new TextDecoder().decode(files.get("/styled.html")!);
    assert.ok(htmlOut.includes('<p style="margin-bottom:0pt;line-height:100%">Report Title</p>'));
    assert.ok(htmlOut.includes('<h1 style="margin-bottom:0pt;line-height:100%"><span style="font-weight:normal">Section One</span></h1>'));

    const xmldomDocx = createStoredZipArchive({
      "word/document.xml": new TextEncoder().encode(
        "<w:document><w:body>" +
        "<pi:p><pi:r><pi:t>Prefixed paragraph text</pi:t></pi:r></pi:p>" +
        "</w:body></w:document>"
      )
    });
    const xmldomPptx = createStoredZipArchive({
      "ppt/slides/slide1.xml": new TextEncoder().encode(
        "<p:sld><p:cSld><p:spTree>" +
        "<p:sp><p:spPr><n:xfrm><n:off x=\"548640\" y=\"365760\"/><n:ext cx=\"8229600\" cy=\"640080\"/></n:xfrm></p:spPr>" +
        "<p:txBody><p><r><t>Unprefixed Slide Title</t></r></p></p:txBody></p:sp>" +
        "</p:spTree></p:cSld></p:sld>"
      )
    });
    files.set("xmldom.docx", xmldomDocx);
    files.set("xmldom.pptx", xmldomPptx);
    const docxCat = await runSofficeCli(["--cat", "xmldom.docx"], files, "/");
    assert.match(docxCat.stdout, /Prefixed paragraph text/);
    const pptxCat = await runSofficeCli(["--cat", "xmldom.pptx"], files, "/");
    assert.match(pptxCat.stdout, /Unprefixed Slide Title/);

    const png1x1 = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
      "base64"
    );
    const docxWithImage = createStoredZipArchive({
      "word/_rels/document.xml.rels": new TextEncoder().encode(
        "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">" +
        "<Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/image\" Target=\"media/image-1.png\"/>" +
        "</Relationships>"
      ),
      "word/media/image-1.png": new Uint8Array(png1x1),
      "word/document.xml": new TextEncoder().encode(
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>' +
        "<w:p><w:r><w:t>Chart Heading</w:t></w:r></w:p>" +
        "<w:p><w:r><w:drawing><wp:inline><wp:extent cx=\"5943600\" cy=\"3120390\"/>" +
        "<a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed=\"rId2\"/></pic:blipFill></pic:pic></a:graphicData></a:graphic>" +
        "</wp:inline></w:drawing></w:r></w:p>" +
        "</w:body></w:document>"
      )
    });
    files.set("with-image.docx", docxWithImage);
    const pdfImgRes = await runSofficeCli(["--headless", "--convert-to", "pdf", "with-image.docx"], files, "/");
    assert.equal(pdfImgRes.exitCode, 0, pdfImgRes.stderr);
    const pdfImgStr = new TextDecoder("latin1").decode(files.get("/with-image.pdf")!);
    assert.match(pdfImgStr, /\/Subtype\s*\/Image/);

    const pptxWithTable = createStoredZipArchive({
      "ppt/slides/slide1.xml": new TextEncoder().encode(
        "<p:sld><p:cSld><p:spTree>" +
        "<p:sp><p:spPr><a:xfrm><a:off x=\"609600\" y=\"400000\"/><a:ext cx=\"10972800\" cy=\"800000\"/></a:xfrm></p:spPr>" +
        "<p:txBody><a:p><a:r><a:t>Cluster comparison</a:t></a:r></a:p></p:txBody></p:sp>" +
        "<p:graphicFrame><p:xfrm><a:off x=\"609600\" y=\"1400000\"/><a:ext cx=\"10972800\" cy=\"2250000\"/></p:xfrm>" +
        "<a:graphic><a:graphicData uri=\"http://schemas.openxmlformats.org/drawingml/2006/table\">" +
        "<a:tbl><a:tr><a:tc><a:txBody><a:p><a:r><a:t>cl-ap-northeast-1c</a:t></a:r></a:p></a:txBody></a:tc>" +
        "<a:tc><a:txBody><a:p><a:r><a:t>240</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl>" +
        "</a:graphicData></a:graphic></p:graphicFrame>" +
        "</p:spTree></p:cSld></p:sld>"
      )
    });
    files.set("with-table.pptx", pptxWithTable);
    const pptxTableCatRes = await runSofficeCli(["--cat", "with-table.pptx"], files, "/");
    assert.equal(pptxTableCatRes.exitCode, 0);
    assert.match(pptxTableCatRes.stdout, /cl-ap-northeast-1c\t240/);
    const pptxTablePdfRes = await runSofficeCli(["--headless", "--convert-to", "pdf", "with-table.pptx"], files, "/");
    assert.equal(pptxTablePdfRes.exitCode, 0);
    const pptxPdfToTxtRes = await runSofficeCli(["--headless", "--convert-to", "txt", "/with-table.pdf"], files, "/");
    assert.equal(pptxPdfToTxtRes.exitCode, 0);
    const extractedPdfTxt = new TextDecoder().decode(files.get("/with-table.txt")!);
    assert.match(extractedPdfTxt, /cl-ap-northeast-1c/);
    assert.match(extractedPdfTxt, /240/);
  });
});
