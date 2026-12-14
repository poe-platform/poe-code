import { expect, it, vi } from "vitest";
import { PdfDocument } from "../document.js";
import { cosDict, cosName, dictSet } from "../ast.js";
import { parseContentEvents } from "./parser.js";
import { evaluateContentStreamToDisplayList } from "./evaluator.js";
import { renderDisplayListToBitmap } from "../render/raster.js";

function fixture(content: string) {
  const document = PdfDocument.create();
  const page = document.addPage([80, 60]);
  const resources = cosDict({ Font: cosDict({ F: cosDict({
    Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica")
  }) }) });
  dictSet(page.pageDict, "Resources", resources);
  return (glyphsAsPaths: boolean, onTextGlyph?: () => void) => evaluateContentStreamToDisplayList({
    pageIndex: 0, width: 80, height: 60, cosDoc: document.cos, resourcesDict: resources,
    nodes: parseContentEvents(new TextEncoder().encode(content)), glyphsAsPaths, onTextGlyph
  });
}

it("emits completed glyph paths without computing extraction bounds", () => {
  const evaluate = fixture("BT /F 12 Tf 4 20 Td (Hello) Tj ET");
  const original = evaluate(false);
  const hypot = vi.spyOn(Math, "hypot");
  let calls: number;
  let actual: ReturnType<typeof evaluate>;
  try { actual = evaluate(true); calls = hypot.mock.calls.length; }
  finally { hypot.mockRestore(); }
  expect(actual.glyphs).toHaveLength(0);
  expect(actual.operations).toEqual(original.operations!.map(operation => {
    if (operation.kind !== "glyph") throw new Error("Expected glyph");
    return { kind: "path", glyphOutline: true, value: operation.value.outline };
  }));
  expect(calls).toBeLessThan(10);
});

it.each(Array.from({ length: 8 }, (_, i) => i))("preserves rendering mode %i and subsequent text clipping", mode => {
  const evaluate = fixture(`q 0.2 0.4 0.8 rg 1 0 0 RG 0.4 w BT /F 16 Tf 1 Tc 2 Tw 90 Tz 3 Ts ${mode} Tr 0.9 0.2 -0.1 1 8 20 Tm (Hi A) Tj ET 0 1 0 rg 0 0 80 60 re f Q BT /F 12 Tf 5 5 Td (end) Tj ET`);
  const original = evaluate(false), actual = evaluate(true);
  for (const antialiasText of [true, false]) for (const hideText of [true, false]) {
    const options = { scale: 1, antialiasText, antialiasVector: !antialiasText, hideText };
    expect(renderDisplayListToBitmap(actual, options).data).toEqual(renderDisplayListToBitmap(original, options).data);
  }
});

it("preserves extraction callbacks and fallback glyphs", () => {
  const evaluate = fixture("BT /F 12 Tf 4 20 Td (Hi) Tj /Missing 10 Tf (X) Tj ET");
  const calls = vi.fn(), originalCalls = vi.fn();
  const original = evaluate(false, originalCalls), actual = evaluate(true, calls);
  expect(actual).toEqual(original);
  expect(calls.mock.calls).toEqual(originalCalls.mock.calls);
  const fallback = evaluate(true).glyphs;
  expect(fallback.map(glyph => glyph.unicode)).toEqual(["X"]);
});
