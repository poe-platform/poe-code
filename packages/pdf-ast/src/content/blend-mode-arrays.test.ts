import { expect, it } from "vitest";
import { cosArray, cosDict, cosName, cosNumber, dictSet, type PdfCosNode } from "../ast.js";
import { PdfDocument } from "../document.js";

function blendPage(mode: PdfCosNode, indirect = false) {
  const doc = PdfDocument.create(), page = doc.addPage([16, 16]);
  dictSet(page.pageDict, "Resources", cosDict({ ExtGState: cosDict({
    Multiply: cosDict({ BM: cosName("Multiply") }),
    Selected: cosDict({ BM: indirect ? doc.cos.allocateObject(mode) : mode }),
  }) }));
  page.setRawContentStream("/Multiply gs 0 0 4 4 re f q /Selected gs 4 0 4 4 re f Q 8 0 4 4 re f");
  return PdfDocument.load(doc.save()).getPage(0);
}

it.each([
  [[], undefined],
  [["UnknownMode"], undefined],
  [["UnknownMode", "OtherUnknown"], undefined],
  [["UnknownMode", "Multiply"], "Multiply"],
  [["Screen", "Multiply"], "Screen"],
  [["Compatible", "Multiply"], undefined],
  [["Normal", "Multiply"], undefined],
] as const)("selects the first supported name or Normal from %j and restores q/Q state", (names, selected) => {
  for (const indirect of [false, true]) {
    const page = blendPage(cosArray(names.map(name => cosName(name))), indirect);
    expect(page.evaluateDisplayList().paths.map(path => path.blendMode)).toEqual(["Multiply", selected, "Multiply"]);
  }
});

it.each([
  cosNumber(1), cosDict(), cosArray([cosNumber(1)]), cosArray([cosName("UnknownMode"), cosNumber(1)]),
])("rejects malformed blend operands instead of applying array fallback: %j", mode => {
  expect(() => blendPage(mode).evaluateDisplayList()).toThrow(expect.objectContaining({ code: "E_PARSE", message: "Invalid PDF blend mode" }));
});

it("keeps unsupported single names distinct from exhausted arrays", () => {
  expect(() => blendPage(cosName("UnknownMode")).evaluateDisplayList()).toThrow(expect.objectContaining({ code: "E_CAPABILITY", message: "Unsupported PDF blend mode" }));
});
