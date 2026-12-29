import {expect, it} from "vitest";
import {PDFDocument, PDFRawStream, decodePDFRawStream} from "pdf-lib";
import {renderPdf, type LayoutDocument, type Paragraph, type Placement} from "./index.js";

const fonts: LayoutDocument["fonts"] = [{id: "body", standard: "Courier"}];
const p = (text: string): Paragraph => ({kind: "paragraph", runs: [{text, font: "body", size: 10}]});

it.each([1, 2, 3].flatMap(count => [0, count].flatMap(headerRows => [0, 1].flatMap(spare =>
  (["error", "lines"] as const).flatMap(rowSplit => [false, true].map(keepTogether => ({
    count, headerRows, spare, rowSplit, keepTogether
  })))
))))("fits $count rows with $headerRows headers, $spare pt spare, $rowSplit splits, keep=$keepTogether", async c => {
  const page = {width: 120, height: 20 + c.count * 20 + c.spare, margin: 10};
  const texts = Array.from({length: c.count}, (_, i) => `HEADER${i + 1}`);
  const boxes: Placement[] = [];
  const bytes = await renderPdf({fonts, page, blocks: [{
    kind: "table", widths: [1], headerRows: c.headerRows, rowSplit: c.rowSplit,
    keepTogether: c.keepTogether, rows: texts.map(text => [p(text)])
  }]}, {onPlacement: box => boxes.push(box)});
  const pdf = await PDFDocument.load(bytes);
  expect(pdf.getPageCount()).toBe(1);
  expect(pdf.getPage(0).getSize()).toEqual({width: page.width, height: page.height});
  const operators = pdf.context.enumerateIndirectObjects().flatMap(([, object]) =>
    object instanceof PDFRawStream ? [new TextDecoder().decode(decodePDFRawStream(object).decode())] : []
  ).join("\n");
  expect([...operators.matchAll(/<([0-9A-F]+)> Tj/gu)].map(match => Buffer.from(match[1]!, "hex").toString("ascii"))).toEqual(texts);
  expect(boxes.filter(box => box.kind === "cell")).toEqual(texts.map((_, i) => ({
    kind: "cell", page: 1, x: 10, y: 10 + i * 20, width: 100, height: 20
  })));
  expect(boxes.filter(box => box.kind === "text").map(box => box.text)).toEqual(texts);
  for (const box of boxes) {
    expect(box.page).toBe(1);
    expect(box.x).toBeGreaterThanOrEqual(page.margin);
    expect(box.y).toBeGreaterThanOrEqual(page.margin);
    expect(box.x + box.width).toBeLessThanOrEqual(page.width - page.margin);
    expect(box.y + box.height).toBeLessThanOrEqual(page.height - page.margin);
  }
});

it.each([1, 3].flatMap(count => (["error", "lines"] as const).flatMap(rowSplit =>
  [false, true].flatMap(keepTogether => [false, true].map(body => ({count, rowSplit, keepTogether, body})))
)))("rejects $count headers with overflow or body: $rowSplit splits, keep=$keepTogether, body=$body", async c => {
  const boxes: Placement[] = [];
  await expect(renderPdf({fonts, page: {width: 120, height: 20 + c.count * 20 - (c.body ? 0 : 1), margin: 10}, blocks: [{
    kind: "table", widths: [1], headerRows: c.count, rowSplit: c.rowSplit, keepTogether: c.keepTogether,
    rows: [...Array.from({length: c.count}, (_, i) => [p(`HEADER${i + 1}`)]), ...(c.body ? [[p("BODY")]] : [])]
  }]}, {onPlacement: box => boxes.push(box)})).rejects.toMatchObject({code: "E_CAPABILITY"});
  expect(boxes).toEqual([]);
});
