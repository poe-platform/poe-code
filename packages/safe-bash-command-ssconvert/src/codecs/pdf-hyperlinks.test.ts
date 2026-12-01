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

for (const scale of [50, 100]) for (const alignment of ["left", "center", "right"] as const) {
  it(`covers overflowing ${alignment} link glyphs at ${scale}% without linking the neighboring cell`, async () => {
    const book = await readGnumeric(new TextEncoder().encode(`<g:Workbook xmlns:g="http://www.gnumeric.org/v10.dtd"><g:Sheets><g:Sheet><g:Name>S</g:Name>
      <g:PrintInformation><g:Scale type="percentage" percentage="${scale}"/><g:Header Left="" Middle="" Right=""/><g:Footer Left="" Middle="" Right=""/></g:PrintInformation>
      <g:Styles><g:StyleRegion startRow="0" endRow="0" startCol="3" endCol="3"><g:Style HAlign="GNM_HALIGN_${alignment.toUpperCase()}"><g:HyperLink type="GnmHLinkURL" target="https://example.test/long/linked/label"/></g:Style></g:StyleRegion></g:Styles>
      <g:Cells><g:Cell Row="1" Col="0" ValueType="60">Anchor</g:Cell><g:Cell Row="0" Col="3" ValueType="60">https://example.test/long/linked/label</g:Cell><g:Cell Row="0" Col="7" ValueType="60">Other</g:Cell></g:Cells>
      </g:Sheet></g:Sheets></g:Workbook>`), context);
    const display = PdfDocument.load(await writePdf(book, [], context)).getPage(0).evaluateDisplayList();
    expect(display.annotations).toHaveLength(1);
    const rect = display.annotations[0]!.rect;
    const linkedBaseline = display.glyphs.find(glyph => glyph.unicode === ":")!.baselineY;
    const row = display.glyphs.filter(glyph => glyph.baselineY === linkedBaseline);
    const glyphs = row.slice(0, -5);
    expect(glyphs.length).toBeGreaterThan(20);
    for (const glyph of glyphs) {
      expect(glyph.bbox[0]).toBeGreaterThanOrEqual(rect[0] - 0.01);
      expect(glyph.bbox[2]).toBeLessThanOrEqual(rect[2] + 0.01);
    }
    expect(rect[2]).toBeLessThan(row.at(-5)!.bbox[0]);
  });
}

for (const blocked of [false, true]) it(`clips a long hyperlink to ${blocked ? "the populated neighbor" : "the printable page"}`, async () => {
  const book = await readGnumeric(new TextEncoder().encode(`<g:Workbook xmlns:g="http://www.gnumeric.org/v10.dtd"><g:Sheets><g:Sheet><g:Name>S</g:Name>
    <g:PrintInformation><g:Header Left="" Middle="" Right=""/><g:Footer Left="" Middle="" Right=""/></g:PrintInformation>
    <g:Styles><g:StyleRegion startRow="0" endRow="0" startCol="0" endCol="0"><g:Style><g:HyperLink type="GnmHLinkURL" target="https://example.test/"/></g:Style></g:StyleRegion></g:Styles>
    <g:Cells><g:Cell Row="0" Col="0" ValueType="60">${"long label ".repeat(30)}</g:Cell>${blocked ? '<g:Cell Row="0" Col="1" ValueType="60">Other</g:Cell>' : ""}</g:Cells>
    </g:Sheet></g:Sheets></g:Workbook>`), context);
  const display = PdfDocument.load(await writePdf(book, [], context)).getPage(0).evaluateDisplayList();
  const rect = display.annotations[0]!.rect;
  expect(rect[0]).toBe(72);
  if (blocked) {
    expect(rect[2]).toBe(120);
    expect(rect[2]).toBeLessThan(display.glyphs.find(glyph => glyph.unicode === "O")!.bbox[0]);
  } else {
    expect(rect[2]).toBeGreaterThan(500);
    expect(rect[2]).toBeLessThanOrEqual(display.width - 72);
  }
});
