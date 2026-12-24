import assert from "node:assert/strict";
import {test} from "node:test";
import {parseHtmlBlocks} from "./html.js";

for (const side of ["top", "right", "bottom", "left"] as const)
test(`HTML ${side} width updates preserve border components and declaration order`, () => {
  for (const [value, width] of [["0", 0.5], ["0pt", 0], ["thin", 0.05], ["medium", 0.5], ["thick", 0.75], ["4px", 3]] as const) {
    const [block] = parseHtmlBlocks(`<p style="padding:4pt;border:2pt solid #c00;border-${side}-width:${value}">Text</p>`);
    for (const edge of ["top", "right", "bottom", "left"] as const) {
      const border = edge === "bottom" ? block!.bottomBorder : block!.paragraphBox?.borders[edge];
      const expectedWidth = edge === side ? width : 2;
      assert.deepEqual(border && {width: border.width, color: border.color}, expectedWidth ? {width: expectedWidth, color: "cc0000"} : undefined);
      assert.equal(edge === "bottom" ? block!.bottomBorder?.space : block!.paragraphBox?.padding[edge], expectedWidth ? 4 : undefined);
    }
  }
  const [restored] = parseHtmlBlocks(`<p style="border:2pt solid #c00;border-${side}-width:0pt;border-${side}-width:5pt">Text</p>`);
  assert.equal((side === "bottom" ? restored!.bottomBorder : restored!.paragraphBox?.borders[side])?.width, 5);
  const [reset] = parseHtmlBlocks(`<p style="border:2pt solid #c00;border-${side}-width:5pt !important;border:1pt solid blue">Text</p>`);
  assert.equal((side === "bottom" ? reset!.bottomBorder : reset!.paragraphBox?.borders[side])?.width, 1);
});

test("HTML width updates retain bottom border styles and only affect paragraphs with styled borders", () => {
  for (const style of ["dotted", "dashed", "double"] as const) {
    const [block] = parseHtmlBlocks(`<p style="border-bottom:3pt ${style} #00c;padding-bottom:6pt;border-width:0pt;BORDER-BOTTOM-WIDTH: /* width */ 2PT">Text</p>`);
    assert.deepEqual(block!.bottomBorder, {width: 2, color: "0000cc", space: 6, style});
  }
  const blocks = parseHtmlBlocks('<p style="border:2pt solid red;border-width:3pt !important;border-width:4pt">A<span style="border-width:0pt">B</span></p><p style="border-width:4pt">C</p><h1 style="border:2pt solid red;border-width:4pt">Heading</h1><p style="border:none;border-width:4pt">D</p>');
  assert.equal(blocks[0]!.bottomBorder?.width, 4);
  for (const block of blocks.slice(1)) {
    assert.equal(block.paragraphBox, undefined);
    assert.equal(block.bottomBorder, undefined);
  }
});
