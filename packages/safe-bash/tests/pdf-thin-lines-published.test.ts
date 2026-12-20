import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";

test("bundled PDF renderer aligns solid thin strokes to one opaque device pixel", () => {
  const page = PdfDocument.create().addPage([128, 96]);
  page.setRawContentStream("0 G .1 w 80.1 10.3 m 80.1 60.8 l S");
  const bitmap = page.renderToBitmap({ scale: 1, thinLineMode: "solid" });
  assert.deepEqual([bitmap.width, bitmap.height], [128, 96]);
  for (const x of [79, 80, 81]) {
    const index = (50 * bitmap.width + x) * 4;
    const gray = x === 80 ? 0 : 255;
    assert.deepEqual(Array.from(bitmap.data.subarray(index, index + 4)), [gray, gray, gray, 255]);
  }
});
