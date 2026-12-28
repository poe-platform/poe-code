import {expect, it} from "vitest";
import {PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream} from "pdf-lib";
import {renderPdf, type LayoutDocument, type Paragraph, type Placement} from "./index.js";

const p = (text: string): Paragraph => ({kind: "paragraph", runs: [{text, font: "body", size: 10}]});
const fonts: LayoutDocument["fonts"] = [{id: "body", standard: "Courier"}];
const page = {width: 100, height: 100, margin: 10};

async function pageTexts(bytes: Uint8Array) {
  const pdf = await PDFDocument.load(bytes);
  return pdf.getPages().map(page => {
    const contents = page.node.Contents() as PDFArray;
    return contents.asArray().flatMap(ref => {
      const stream = pdf.context.lookup(ref) as PDFRawStream;
      const operators = new TextDecoder().decode(decodePDFRawStream(stream).decode());
      return [...operators.matchAll(/<([0-9A-F]+)> Tj/gu)].map(match => Buffer.from(match[1]!, "hex").toString("ascii"));
    });
  });
}

it.each([5, 8].flatMap(lines => [0, 1].flatMap(headers => [false, true].map(filler => ({lines, headers, filler})))))(
  "keeps a heading with a split row ($lines lines, $headers headers, filler=$filler)", async c => {
    const geometry = {...page, width: 120};
    const boxes: Placement[] = [];
    const rowLines = Array.from({length: c.lines}, (_, i) => `row${i + 1}`);
    const bytes = await renderPdf({fonts, page: geometry, blocks: [
      ...(c.filler ? [p("a\nb\nc\nd")] : []),
      {...p("Heading"), keepWithNext: true},
      {kind: "table", widths: [1], rowSplit: "lines", headerRows: c.headers,
        rows: [...(c.headers ? [[p("HEAD")]] : []), [p(rowLines.join("\n"))]]}
    ]}, {yield: async () => {}, onPlacement: box => boxes.push(box)});
    const pages = await pageTexts(bytes);
    const headingPage = c.filler ? 2 : 1;
    expect(boxes.find(box => box.text === "Heading")?.page).toBe(headingPage);
    expect(boxes.find(box => box.text === "row1")?.page).toBe(headingPage);
    expect(pages[headingPage - 1]).toContain("Heading");
    expect(pages[headingPage - 1]).toContain("row1");
    expect(pages.length).toBeGreaterThan(headingPage);
    expect(pages.flat().filter(text => text.startsWith("row"))).toEqual(rowLines);
    expect(boxes.filter(box => box.text?.startsWith("row")).map(box => box.text)).toEqual(rowLines);
    for (const texts of pages.slice(headingPage - 1)) {
      expect(texts.filter(text => text === "HEAD")).toHaveLength(c.headers);
      expect(texts.some(text => text.startsWith("row"))).toBe(true);
    }
    for (const box of boxes) {
      expect(box.x).toBeGreaterThanOrEqual(geometry.margin);
      expect(box.y).toBeGreaterThanOrEqual(geometry.margin);
      expect(box.x + box.width).toBeLessThanOrEqual(geometry.width - geometry.margin);
      expect(box.y + box.height).toBeLessThanOrEqual(geometry.height - geometry.margin);
    }
  }
);

it.each([undefined, "error"] as const)("reserves the whole first row for an unsplittable table (%s)", async rowSplit => {
  const boxes: Placement[] = [];
  await expect(renderPdf({fonts, page, blocks: [
    {...p("heading"), keepWithNext: true},
    {kind: "table", widths: [1], ...(rowSplit === undefined ? {} : {rowSplit}),
      rows: [[p("one\ntwo\nthree\nfour\nfive")]]}
  ]}, {yield: async () => {}, onPlacement: box => boxes.push(box)})).rejects.toMatchObject({
    code: "E_CAPABILITY", message: "Indivisible layout exceeds page"
  });
  expect(boxes).toEqual([]);
});

it.each([
  {name: "whole two-row table", height: 100, filler: "first\nsecond", heading: true, table: true, headers: 0, rows: 2, split: undefined, pages: [["first", "second"], ["heading", "row1", "row2"]]},
  {name: "whole table with line splits", height: 100, filler: "first\nsecond", heading: true, table: true, headers: 0, rows: 2, split: "lines" as const, pages: [["first", "second"], ["heading", "row1", "row2"]]},
  {name: "whole table with repeated header", height: 120, filler: "first\nsecond", heading: true, table: true, headers: 1, rows: 3, split: undefined, pages: [["first", "second"], ["heading", "row1", "row2", "row3"]]},
  {name: "whole table with repeated header and line splits", height: 120, filler: "first\nsecond", heading: true, table: true, headers: 1, rows: 3, split: "lines" as const, pages: [["first", "second"], ["heading", "row1", "row2", "row3"]]},
  {name: "splittable table", height: 100, filler: "first\nsecond", heading: true, table: false, headers: 0, rows: 2, split: undefined, pages: [["first", "second", "heading", "row1"], ["row2"]]},
  {name: "ample space", height: 200, filler: "first\nsecond", heading: true, table: true, headers: 0, rows: 2, split: undefined, pages: [["first", "second", "heading", "row1", "row2"]]},
  {name: "unconstrained heading", height: 100, filler: "first\nsecond", heading: false, table: true, headers: 0, rows: 2, split: undefined, pages: [["first", "second", "heading"], ["row1", "row2"]]},
  {name: "short first page", height: 100, filler: "first\nsecond\nthird", heading: true, table: true, headers: 0, rows: 2, split: undefined, pages: [["first", "second", "third"], ["heading", "row1", "row2"]]},
  {name: "splittable table with repeated header", height: 120, filler: "first\nsecond", heading: true, table: false, headers: 1, rows: 3, split: "lines" as const, pages: [["first", "second", "heading", "row1", "row2"], ["row1", "row3"]]}
])("composes heading and table keeps: $name", async c => {
  const boxes: Placement[] = [];
  const bytes = await renderPdf({fonts, page: {...page, height: c.height}, blocks: [
    p(c.filler), {...p("heading"), keepWithNext: c.heading},
    {kind: "table", widths: [1], keepTogether: c.table, headerRows: c.headers,
      ...(c.split === undefined ? {} : {rowSplit: c.split}),
      rows: Array.from({length: c.rows}, (_, i) => [p(`row${i + 1}`)])}
  ]}, {yield: async () => {}, onPlacement: box => boxes.push(box)});
  expect(boxes.filter(box => box.kind === "text").map(box => [box.text, box.page])).toEqual(
    c.pages.flatMap((texts, index) => texts.map(text => [text, index + 1]))
  );
  expect(await pageTexts(bytes)).toEqual(c.pages);
  if (c.table) expect(new Set(boxes.filter(box => box.kind === "cell").map(box => box.page)).size).toBe(1);
  for (const box of boxes) expect(box.y + box.height).toBeLessThanOrEqual(c.height - page.margin);
});

it("keeps a paragraph chain with a complete table that exactly fills a page", async () => {
  const boxes: Placement[] = [];
  const bytes = await renderPdf({fonts, page, blocks: [
    p("filler"), {...p("section"), keepWithNext: true}, {...p("caption"), keepWithNext: true},
    {kind: "table", widths: [1], keepTogether: true, rows: [[p("row1")], [p("row2")]]}
  ]}, {yield: async () => {}, limits: {pages: 2, glyphs: 40}, onPlacement: box => boxes.push(box)});
  expect(boxes.filter(box => box.kind === "text").map(box => [box.text, box.page])).toEqual([
    ["filler", 1], ["section", 2], ["caption", 2], ["row1", 2], ["row2", 2]
  ]);
  expect(await pageTexts(bytes)).toEqual([["filler"], ["section", "caption", "row1", "row2"]]);
});

it.each([undefined, "lines"] as const)("rejects an oversized heading/table group before drawing it (%s)", async rowSplit => {
  const boxes: Placement[] = [];
  await expect(renderPdf({fonts, page: {...page, height: 99}, blocks: [
    {...p("heading"), keepWithNext: true},
    {kind: "table", widths: [1], keepTogether: true, ...(rowSplit === undefined ? {} : {rowSplit}),
      rows: [[p("row1")], [p("row2")], [p("row3")]]}
  ]}, {yield: async () => {}, onPlacement: box => boxes.push(box)})).rejects.toMatchObject({
    code: "E_CAPABILITY", message: "Indivisible layout exceeds page"
  });
  expect(boxes).toEqual([]);
});

it.each(["glyphs", "layoutWork"] as const)("bounds all table rows during keep lookahead with the %s budget", async budget => {
  const boxes: Placement[] = [];
  await expect(renderPdf({fonts, page, blocks: [
    {...p("heading"), keepWithNext: true},
    {kind: "table", widths: [1], keepTogether: true, rows: [[p("row1")], [p("x".repeat(1000))]]}
  ]}, {yield: async () => {}, limits: {[budget]: 100}, onPlacement: box => boxes.push(box)})).rejects.toMatchObject({code: "E_LIMIT"});
  expect(boxes).toEqual([]);
});
