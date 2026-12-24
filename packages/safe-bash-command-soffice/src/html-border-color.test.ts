import assert from "node:assert/strict";
import {test} from "node:test";
import {parseHtmlBlocks} from "./html.js";

test("HTML border colors retain bottom styles, widths and padding", () => {
  for (const style of ["dotted", "dashed", "double"] as const) {
    const [block] = parseHtmlBlocks(`<p style="border-bottom:3pt ${style} #00c;padding-bottom:6pt;BORDER-COLOR: /* color */ rgb(204,0,0)">Text</p>`);
    assert.deepEqual(block!.bottomBorder, {width: 3, color: "cc0000", space: 6, style});
    assert.equal(block!.paragraphBox, undefined);
  }
});

test("HTML border colors retain declaration order and colors across border resets", () => {
  for (const rules of [
    "border-color:#c00;border:2pt solid",
    "border:2pt solid blue;border-color:#c00 !important;border:none;border:2pt solid",
    "border:2pt solid blue;border-width:0pt;border-color:#c00;border-width:2pt",
    "border:2pt solid blue;border-color:green !important;border-color:#c00"
  ]) {
    const [block] = parseHtmlBlocks(`<p style="${rules}">Text</p>`);
    assert.deepEqual(block!.bottomBorder, {width: 2, color: "cc0000", space: 1.4});
    for (const side of ["top", "right", "left"] as const) {
      assert.deepEqual(block!.paragraphBox?.borders[side], {width: 2, color: "cc0000"});
    }
  }
});

test("HTML border colors affect only paragraph borders without creating visible borders", () => {
  const blocks = parseHtmlBlocks('<p style="border:2pt solid blue">A<span style="border-color:red">B</span></p><p style="border-color:red">C</p><h1 style="border:2pt solid blue;border-color:red">Heading</h1><p style="border:2pt solid blue;border:none;border-color:red">D</p>');
  assert.equal(blocks[0]!.bottomBorder?.color, "0000ff");
  for (const block of blocks.slice(1)) {
    assert.equal(block.paragraphBox, undefined);
    assert.equal(block.bottomBorder, undefined);
  }
});
