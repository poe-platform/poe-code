import { expect, it } from "vitest";
import { PdfMemoryBudget } from "./memory-budget.js";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, decodeStreamObject, dictGet, dictSet } from "./index.js";

const numbers = (values: number[]) => cosArray(values.map(value => cosNumber(value)));

it.each([[2, 2], [2, 1.5]])("scales authored annotation coordinates by %s, %s through save/reload", (x, y) => {
  const source = PdfDocument.create(), page = source.addPage([100, 70]);
  page.drawRect({ x: 1, y: 2, width: 3, height: 4 });
  const content = page.getContentAst();
  const appearance = cosStream(cosDict({ Subtype: cosName("Form"), BBox: numbers([0, 0, 20, 10]) }), new TextEncoder().encode("0 0 20 10 re f\n"));
  const fixtures = [
    { subtype: "Highlight", key: "QuadPoints", paths: [[10, 20, 30, 20, 10, 10, 30, 10]] },
    { subtype: "Line", key: "L", paths: [[10, 10, 30, 20]] },
    { subtype: "Polygon", key: "Vertices", paths: [[10, 10, 30, 20, 20, 10]] },
    { subtype: "Ink", key: "InkList", paths: [[10, 10, 20, 20, 30, 10], [12, 12, 28, 18]] },
    { subtype: "Square", key: undefined, paths: [] },
  ];
  dictSet(page.dict, "Annots", source.cos.allocateObject(cosArray(fixtures.map(({ subtype, key, paths }) => {
    const annotation = cosDict({ Type: cosName("Annot"), Subtype: cosName(subtype), Rect: numbers([10, 10, 30, 20]), Contents: cosString("unchanged"), F: cosNumber(4) });
    if (key) dictSet(annotation, key, source.cos.allocateObject(key === "InkList"
      ? cosArray(paths.map(path => source.cos.allocateObject(numbers(path))))
      : cosArray(paths[0]!.map(value => source.cos.allocateObject(cosNumber(value))))));
    else dictSet(annotation, "AP", cosDict({ N: source.cos.allocateObject(appearance) }));
    return source.cos.allocateObject(annotation);
  }))));
  const document = PdfDocument.load(source.save());
  document.getPage(0).scaleAnnotations(x, y);
  const output = PdfDocument.load(document.save()), result = output.getPage(0);
  expect(result.getMediaBox()).toEqual([0, 0, 100, 70]);
  expect(result.getContentAst()).toEqual(content);
  const annotations = output.cos.resolveArray(dictGet(result.dict, "Annots"))!;
  fixtures.forEach(({ subtype, key, paths }, index) => {
    const annotation = output.cos.resolveDict(annotations.items[index])!;
    expect(dictGet(annotation, "Subtype")).toMatchObject({ kind: "name", decoded: subtype });
    expect(dictGet(annotation, "Contents")).toMatchObject({ kind: "string", bytes: new TextEncoder().encode("unchanged") });
    expect(dictGet(annotation, "F")).toMatchObject({ kind: "number", value: 4 });
    expect(output.cos.resolveArray(dictGet(annotation, "Rect"))!.items.map(n => n.kind === "number" && n.value)).toEqual([10 * x, 10 * y, 30 * x, 20 * y]);
    if (key) {
      const geometry = output.cos.resolveArray(dictGet(annotation, key))!;
      const actual = key === "InkList" ? geometry.items.map(item => output.cos.resolveArray(item)!) : [geometry];
      expect(actual.map(path => path.items.map(n => { const value = output.cos.resolve(n); return value?.kind === "number" && value.value; }))).toEqual(paths.map(path => path.map((value, i) => value * (i % 2 ? y : x))));
    } else {
      const ap = output.cos.resolveDict(dictGet(annotation, "AP"))!;
      const stream = output.cos.resolve(dictGet(ap, "N"))!;
      expect(stream.kind).toBe("stream");
      if (stream.kind !== "stream") throw new Error("missing appearance");
      expect(output.cos.resolveArray(dictGet(stream.dict, "BBox"))!.items.map(n => n.kind === "number" && n.value)).toEqual([0, 0, 20, 10]);
      expect(dictGet(stream.dict, "Matrix")).toBeUndefined();
      expect(decodeStreamObject(stream)).toEqual(decodeStreamObject(appearance));
    }
  });
});


it("admits coordinate copies against the caller memory budget", () => {
  let reject = false;
  const budget = new PdfMemoryBudget(Infinity, { reserve() {
    if (reject) throw new Error("host geometry limit");
    return () => {};
  } });
  const document = PdfDocument.create({ memoryBudget: budget }), page = document.addPage();
  const vertices = numbers(Array.from({ length: 128 }, (_, i) => i));
  const annotation = cosDict({ Subtype: cosName("Polygon"), Rect: numbers([0, 0, 128, 128]), Vertices: vertices });
  dictSet(page.dict, "Annots", cosArray([annotation]));
  const before = budget.liveBytes;
  reject = true;
  expect(() => page.scaleAnnotations(2, 2)).toThrow("host geometry limit");
  expect(dictGet(annotation, "Vertices")).toBe(vertices);
  expect(budget.liveBytes).toBe(before);
  reject = false;
  page.scaleAnnotations(2, 2);
  expect(budget.liveBytes).toBeGreaterThan(before);
  budget.close();
  expect(budget.liveBytes).toBe(0);
});

it("copies shared geometry and preserves malformed coordinate arrays", () => {
  const document = PdfDocument.create(), page = document.addPage();
  const shared = document.cos.allocateObject(numbers([10, 20, 30, 40]));
  const malformed = cosArray([cosNumber(1), cosName("invalid")]);
  const first = cosDict({ L: shared, Vertices: malformed, QuadPoints: numbers([1, 2]) });
  const second = cosDict({ L: shared });
  dictSet(page.dict, "Annots", cosArray([first, second]));
  page.scaleAnnotations(2, 3);
  expect(dictGet(first, "L")).toEqual(numbers([20, 60, 60, 120]));
  expect(dictGet(second, "L")).toEqual(dictGet(first, "L"));
  expect(document.cos.resolveArray(shared)).toEqual(numbers([10, 20, 30, 40]));
  expect(dictGet(first, "Vertices")).toBe(malformed);
  expect(dictGet(first, "QuadPoints")).toEqual(numbers([1, 2]));
});
