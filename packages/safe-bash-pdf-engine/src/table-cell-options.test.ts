import {expect, it} from "vitest";
import {PDFDocument} from "pdf-lib";
import {renderPdf, type Paragraph, type Placement} from "./index.js";

const cell: Paragraph = {kind: "paragraph", runs: [{text: "cell"}]};
const fonts = [{id: "body", standard: "Helvetica" as const}];

it.each<Partial<Paragraph>>([
  {indent: 12}, {spaceBefore: 12}, {spaceAfter: 12}, {id: "target"},
  {outline: "Heading"}, {breakBefore: true}, {keepTogether: true},
  {keepWithNext: true}, {widows: 2}, {orphans: 2}
])("rejects unsupported cell paragraph options %j before placing the table", async options => {
  const placements: Placement[] = [];
  await expect(renderPdf({fonts, blocks: [{kind: "table", widths: [1], rows: [[cell], [{...cell, ...options}]]}]}, {
    onPlacement: box => placements.push(box)
  })).rejects.toMatchObject({code: "E_CAPABILITY", message: expect.stringContaining("Table cell")});
  expect(placements).toEqual([]);
});

it("preserves neutral paragraph options and right-aligned table output", async () => {
  const placements: Placement[] = [];
  const bytes = await renderPdf({fonts, page: {width: 160, height: 120, margin: 10}, blocks: [{
    kind: "table", widths: [1], rows: [[{...cell, indent: 0, spaceBefore: 0, spaceAfter: 0,
      breakBefore: false, keepTogether: false, keepWithNext: false, align: "right", longWord: "error"}]]
  }]}, {onPlacement: box => placements.push(box)});
  expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
  expect(placements[0]).toMatchObject({kind: "cell", x: 10, y: 10, width: 140});
  const text = placements.find(box => box.kind === "text")!;
  expect(text.text).toBe("cell");
  expect(text.y).toBe(14);
  expect(text.x + text.width).toBeCloseTo(146);
});
