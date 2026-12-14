import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, dictGet, dictSet } from "@poe-code/pdf-ast";
import { runQpdfCli } from "./index.js";

it("flattens ink coordinates with page rotation", async () => {
  const doc = PdfDocument.create(), page = doc.addPage([200, 240]);
  const array = (values: number[]) => cosArray(values.map(value => cosNumber(value)));
  page.setRotation(90);
  dictSet(page.dict, "Annots", cosArray([cosDict({ Type: cosName("Annot"), Subtype: cosName("Ink"), Rect: array([25, 35, 115, 85]), F: cosNumber(4), InkList: cosArray([array([30, 40, 65, 80, 110, 45])]) })]));
  const files = new Map([["in.pdf", doc.save()]]);
  const result = await runQpdfCli(["in.pdf", "--flatten-rotation", "out.pdf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = PdfDocument.load(files.get("out.pdf")!), cos = output.cos;
  const annotation = cos.resolveDict(cos.resolveArray(dictGet(output.getPage(0).dict, "Annots"))!.items[0])!;
  const ink = cos.resolveArray(dictGet(annotation, "InkList"))!;
  assert.deepEqual(cos.resolveArray(ink.items[0])!.items.map(item => item.kind === "number" && item.value), [40, 170, 80, 135, 45, 90]);
});
