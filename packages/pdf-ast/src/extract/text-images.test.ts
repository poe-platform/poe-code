import {afterEach, expect, it, vi } from "vitest";
import { PdfDocument } from "../document.js";
import { cosArray, cosDict, cosName, cosNumber, cosStream, dictSet } from "../ast.js";
import { extractPageFromDisplayList } from "./text.js";
import { extractTablesFromDisplayList } from "./tables.js";
import * as images from "./images.js";

afterEach(() => vi.restoreAllMocks());

it("extracts page, form and annotation text without decoding XObject or inline images", () => {
  const doc = PdfDocument.create(), page = doc.addPage([100, 100]);
  const image = doc.embedRgbImage(1, 1, new Uint8Array([255, 0, 0]));
  page.drawImage(image, { x: 0, y: 0, width: 10, height: 10 });
  page.drawText("Caption", { x: 10, y: 80, size: 10 });
  const resources = page.getResourcesDict()!;
  const numbers = (values: number[]) => cosArray(values.map(value => cosNumber(value)));
  const appearance = doc.cos.allocateObject(cosStream(cosDict({
    Type: cosName("XObject"), Subtype: cosName("Form"),
    BBox: numbers([0, 0, 100, 100]), Resources: resources,
  }), new TextEncoder().encode("BT /F1 10 Tf 10 40 Td (Annotation) Tj ET")));
  dictSet(page.pageDict, "Annots", cosArray([cosDict({ Rect: numbers([0, 0, 100, 100]), AP: cosDict({ N: appearance }) })]));
  // Keep inline image parsing and nested form traversal in the text path.
  const form = doc.cos.allocateObject(cosStream(cosDict({
    Type: cosName("XObject"), Subtype: cosName("Form"), BBox: numbers([0, 0, 100, 100]), Resources: resources,
  }), new TextEncoder().encode("BT /F1 10 Tf 10 60 Td (Form) Tj ET BI /W 1 /H 1 /BPC 8 /CS /RGB ID abc EI")));
  const original = page.getContentAst();
  const display = page.evaluateDisplayList();
  page.setContentAst([...original, { kind: "graphics-group", resources: cosDict({ XObject: cosDict({ Form: form }) }), ops: [{ kind: "xobject", name: "Form" }] }]);
  const expected = page.evaluateDisplayList();
  expect(display.images).toHaveLength(1);
  expect(expected.images).toHaveLength(2);
  const xobject = vi.spyOn(images, "decodeXObjectImageToRgba");
  const inline = vi.spyOn(images, "decodeInlineImageNodeToRgba");
  for (const mode of ["logical", "layout", "raw", "bbox"] as const) {
    expect(page.extractPage({ mode })).toEqual({ ...extractPageFromDisplayList(expected, { mode }), tables: extractTablesFromDisplayList(expected) });
  }
  const text = page.extractText();
  expect(text).toContain("Caption");
  expect(text).toContain("Form");
  expect(text).toContain("Annotation");
  expect(xobject).not.toHaveBeenCalled();
  expect(inline).not.toHaveBeenCalled();
  expect(page.evaluateDisplayList()).toEqual(expected);
  expect(xobject).toHaveBeenCalled();
  expect(inline).toHaveBeenCalled();
});
