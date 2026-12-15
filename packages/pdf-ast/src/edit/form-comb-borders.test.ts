import { expect, it } from "vitest";
import { serializeFormAppearanceChunks } from "./form-appearance-chunks.js";
import { generateDocumentFormAppearances } from "./forms.js";
import { PdfDocument } from "../document.js";
import { cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictGet, dictSet } from "../ast.js";

// Geometry is measured after the appearance transform, not by matching emitted operators.
it.each([
  { name: "solid", style: "S", count: 2 },
  { name: "dashed", style: "D", count: 2 },
  { name: "underline", style: "U", count: 0 },
  { name: "beveled", style: "B", count: 0 },
  { name: "inset", style: "I", count: 0 },
  { name: "non-comb", flags: 0, count: 0 },
  { name: "multiline", flags: (1 << 24) | (1 << 12), count: 0 },
  { name: "password", flags: (1 << 24) | (1 << 13), count: 0 },
  { name: "file selection", flags: (1 << 24) | (1 << 20), count: 0 },
  { name: "zero width", border: 0, count: 0 },
  { name: "no color", color: [], count: 0 },
  { name: "RGB border", color: [1, 0, 0], count: 2 },
  { name: "CMYK border", color: [0, 1, 1, 0], count: 2 },
  { name: "no MaxLen", maxLength: null, count: 0 },
  { name: "zero MaxLen", maxLength: 0, count: 0 },
  { name: "fractional MaxLen", maxLength: 2.5, count: 0 },
  { name: "single cell", maxLength: 1, count: 0 },
  { name: "four cells", maxLength: 4, count: 3 },
  { name: "rotated 90", rotation: 90, count: 2 },
  { name: "rotated 180", rotation: 180, count: 2 },
  { name: "rotated 270", rotation: 270, count: 2 },
  { name: "existing transform", existing: true, count: 2 },
])("respects $name for inherited comb borders", ({ style = "S", flags = 1 << 24, border = 2, color = [0], maxLength = 3, rotation = 0, existing = false, count }) => {
  const document = PdfDocument.create(), page = document.addPage([160, 160]);
  const array = (values: number[]) => cosArray(values.map(value => cosNumber(value)));
  const field = document.cos.allocateObject(cosDict({ T: cosString("comb"), FT: cosName("Tx"), Ff: cosNumber(flags),
    ...(maxLength === null ? {} : { MaxLen: cosNumber(maxLength) }), DA: cosString("/Helv 10 Tf 0 g"),
  }));
  const widget = document.cos.allocateObject(cosDict({ Subtype: cosName("Widget"), Parent: field,
    Rect: array([20, 20, 110, 50]), MK: cosDict({ BC: array(color), BG: array([1]), ...(existing ? {} : { R: cosNumber(rotation) }) }),
    BS: cosDict({ W: cosNumber(border), S: cosName(style), D: array([3]) }),
    ...(existing ? { AP: cosDict({ N: document.cos.allocateObject(cosStream(new Uint8Array(), { dict: cosDict({
      BBox: array([5, -2, 95, 28]), Matrix: array([1, 0, 0, 1, 7, 11]),
    }) })) }) } : {}),
  }));
  dictSet(document.cos.resolveDict(field)!, "Kids", cosArray([widget]));
  dictSet(page.pageDict, "Annots", cosArray([widget]));
  dictSet(document.cos.resolveDict(document.cos.rootRef)!, "AcroForm", cosDict({ Fields: cosArray([field]) }));
  document.setFormField("comb", "123");
  generateDocumentFormAppearances(document.cos);
  const result = PdfDocument.load(document.save());
  const paths = result.getPage(0).evaluateDisplayList().paths.filter(path => path.strokeColor && path.segments.length === 2
    && path.segments[0]?.kind === "move" && path.segments[1]?.kind === "line"
    && (style !== "U" || path.segments[0].y !== path.segments[1].y));
  expect(paths).toHaveLength(count);
  for (let index = 0; index < paths.length; index++) {
    const x = (rotation === 90 || rotation === 270 ? 30 : 90) * (index + 1) / maxLength!;
    const expected = rotation === 90 ? [[109, 20 + x], [21, 20 + x]]
      : rotation === 180 ? [[110 - x, 49], [110 - x, 21]]
      : rotation === 270 ? [[21, 50 - x], [109, 50 - x]]
      : [[20 + x, 21], [20 + x, 49]];
    expect(paths[index]!.segments).toEqual([
      { kind: "move", x: expected[0]![0], y: expected[0]![1] },
      { kind: "line", x: expected[1]![0], y: expected[1]![1] },
    ]);
    expect(paths[index]!.strokeWidth).toBe(border);
    if (color.length === 1) expect(paths[index]!.strokeColor).toEqual({ r: 0, g: 0, b: 0 });
    else expect(paths[index]!.strokeColor!.r).toBeGreaterThan(paths[index]!.strokeColor!.g);
    expect((paths[index]!.dashArray ?? [])).toEqual(style === "D" ? [3] : []);
  }
  if (existing) {
    const target = result.cos.resolveDict(result.cos.resolveArray(dictGet(result.getPage(0).pageDict, "Annots"))!.items[0])!;
    const ap = result.cos.resolve(dictGet(result.cos.resolveDict(dictGet(target, "AP"))!, "N"));
    if (ap?.kind !== "stream") throw new Error("Missing appearance");
    const numbers = (key: string) => result.cos.resolveArray(dictGet(ap.dict, key))!.items.map(node => node.kind === "number" ? node.value : undefined);
    expect(numbers("BBox")).toEqual([5, -2, 95, 28]);
    expect(numbers("Matrix")).toEqual([1, 0, 0, 1, 7, 11]);
  }
});


it("streams huge combs in bounded owned chunks and cancels between chunks", () => {
  const controller = new AbortController();
  const chunks = serializeFormAppearanceChunks("", { width: 90, height: 30, comb: true, maxLength: 1_000_000_000,
    combBorder: { width: 1, stroke: "0 G 1 w " }, signal: controller.signal });
  const first = chunks.next().value as Uint8Array, saved = first.slice();
  expect(first.byteLength).toBe(16384);
  expect(new TextDecoder().decode(first)).toContain(" l S ");
  expect(new TextDecoder().decode(first)).not.toContain("e-");
  expect((chunks.next().value as Uint8Array).buffer.byteLength).toBe(16384);
  expect(first).toEqual(saved);
  controller.abort(new Error("cancel comb"));
  expect(() => chunks.next()).toThrow("cancel comb");
});
