import { expect, it } from "vitest";
import { PDFDocument, PDFDict, PDFName, PDFString } from "pdf-lib";
import { PdfDocument } from "@poe-code/pdf-ast";
import { suppliedDefaultFont } from "safe-bash-pdf-engine";
import { readGnumeric } from "./gnumeric.js";
import { writePdf } from "./pdf.js";
import type { CapabilityContext } from "../contracts.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, fonts: { async resolve() { return suppliedDefaultFont().bytes; } },
  limits: { inputBytes: 1000000, outputBytes: 4000000, workbookWork: 4000000, cells: 10000, sheets: 4, operations: 100 } };

for (const scale of [50, 100]) for (const merged of [false, true]) {
  it(`places clipped links on each printed page at ${scale}% scale (merged=${merged})`, async () => {
    const input = new TextEncoder().encode(`<g:Workbook xmlns:g="http://www.gnumeric.org/v10.dtd"><g:Sheets><g:Sheet><g:Name>S</g:Name>
      <g:PrintInformation><g:Scale type="percentage" percentage="${scale}"/><g:do_print_titles value="1"/>
        <g:Header Left="" Middle="" Right=""/><g:Footer Left="" Middle="" Right=""/>
        <g:hPageBreaks><g:break pos="1" type="manual"/></g:hPageBreaks></g:PrintInformation>
      <g:Styles><g:StyleRegion startRow="0" endRow="2" startCol="0" endCol="0"><g:Style>
        <g:HyperLink type="GnmHLinkURL" target="https://example.test/path?x=1&amp;y=2#part"/>
      </g:Style></g:StyleRegion></g:Styles>
      ${merged ? '<g:MergedRegions><g:Merge>A1:A2</g:Merge></g:MergedRegions>' : ''}
      <g:Cells><g:Cell Row="0" Col="0" ValueType="60">Foo</g:Cell>
        <g:Cell Row="2" Col="0" ValueType="60">Bar</g:Cell></g:Cells>
      </g:Sheet></g:Sheets></g:Workbook>`);
    const book = await readGnumeric(input, context);
    const output = await writePdf(book, [], context);
    const pdf = PdfDocument.load(output);
    const raw = await PDFDocument.load(output);
    const annotation = raw.getPage(0).node.Annots()!.lookup(0, PDFDict);
    const uri = annotation.lookup(PDFName.of("A"), PDFDict).lookup(PDFName.of("URI"), PDFString);
    expect(uri.asBytes()).toEqual(new TextEncoder().encode("https://example.test/path?x=1&y=2#part"));
    expect(pdf.pageCount).toBe(2);
    for (let index = 0; index < pdf.pageCount; index++) {
      const display = pdf.getPage(index).evaluateDisplayList();
      expect(display.annotations.length).toBe(index === 1 && merged ? 2 : 1);
      for (const annotation of display.annotations) {
        expect(annotation.uri).toBe("https://example.test/path?x=1&y=2#part");
        const [left, bottom, right, top] = annotation.rect;
        expect(left).toBeGreaterThanOrEqual(0);
        expect(bottom).toBeGreaterThanOrEqual(0);
        expect(right).toBeLessThanOrEqual(display.width);
        expect(top).toBeLessThanOrEqual(display.height);
        expect(right).toBeGreaterThan(left);
        expect(top).toBeGreaterThan(bottom);
      }
      // The bottom-aligned merged label is clipped off the first page.
      if (merged && index === 0) continue;
      const glyph = display.glyphs.find(glyph => glyph.unicode === (index === 0 ? "F" : "B"))!;
      expect(glyph).toBeDefined();
      expect(display.annotations.some(({rect}) => glyph.bbox[0] >= rect[0] && glyph.bbox[2] <= rect[2] &&
        glyph.bbox[1] >= rect[1] && glyph.bbox[3] <= rect[3])).toBe(true);
    }
  });
}
