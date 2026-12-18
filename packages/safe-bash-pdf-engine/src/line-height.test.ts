import {expect, it} from "vitest";
import {PDFDocument} from "pdf-lib";
import {renderPdf, suppliedDefaultFont, type Placement, type TextRun} from "./index.js";

it.each([[6, 1, 6], [6, 1.2, 7.2], [12, 1, 12], [12, 1.2, 14.4], [24, 1.2, 28.8]])(
  "lays out %i-point text at lineHeight %s without a fixed minimum",
  async (size, lineHeight, height) => {
    const boxes: Placement[] = [];
    const bytes = await renderPdf({fonts: [{id: "body", standard: "Helvetica"}], lineHeight,
      page: {width: 100, height: height * 4 + 21, margin: 10},
      blocks: [{kind: "paragraph", runs: [{text: "a\nb\nc\nd", size}], spaceAfter: 0}]
    }, {onPlacement: box => boxes.push(box)});
    expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
    expect(boxes.map(box => box.text)).toEqual(["a", "b", "c", "d"]);
    for (const [index, box] of boxes.entries()) {
      expect(box.height).toBeCloseTo(height);
      expect(box.y).toBeCloseTo(10 + index * height);
    }
  }
);

it.each([
  [[{text: "", size: 6}], [6]],
  [[{text: "\n\na", size: 6}], [6, 6, 6]],
  [[{text: "a\n", size: 6}, {text: "\nb", size: 18}], [6, 18, 18]],
  [[{text: "a", size: 6}, {text: "b", size: 18}], [18]],
  [[], [12]]
] satisfies [TextRun[], number[]][])("uses run sizes for blank and mixed lines: %j", async (runs, heights) => {
  const boxes: Placement[] = [];
  await renderPdf({fonts: [{id: "body", standard: "Helvetica"}], lineHeight: 1,
    blocks: [{kind: "paragraph", runs, spaceAfter: 0}]
  }, {onPlacement: box => boxes.push(box), limits: {glyphs: runs.reduce((sum, run) => sum + [...run.text].filter(c => c !== "\n").length, 0)}});
  expect(boxes.map(box => box.height)).toEqual(heights);
});

it("uses explicit line-height multipliers for original text placement", async () => {
  const boxes: Placement[] = [];
  await renderPdf({fonts: [suppliedDefaultFont()], lineHeight: 2, blocks: [{kind: "paragraph", runs: [{text: "first\nsecond", size: 18}]}]}, {yield: async () => {}, onPlacement: box => boxes.push(box)});
  expect(boxes[1]!.y - boxes[0]!.y).toBe(36);
});
it("rejects invalid line-height before font acquisition", async () => {
  await expect(renderPdf({fonts: [], lineHeight: 4, blocks: []})).rejects.toMatchObject({code: "E_CAPABILITY", message: "Invalid line-height multiplier"});
});
