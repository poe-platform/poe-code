import {expect, it} from "vitest";
import {PdfDocument} from "../document.js";

it("places image occurrences among text in page reading order, independent of paint order", () => {
  const doc = PdfDocument.create();
  const image = {width: 2, height: 1, data: new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255])};
  const first = doc.addPage([300, 400]);
  first.drawText("Before", {x: 30, y: 300, size: 12});
  first.drawText("After", {x: 30, y: 180, size: 12});
  first.drawImage(image, {x: 30, y: 220, width: 80, height: 40});
  first.drawImage(image, {x: 30, y: 340, width: 80, height: 40});
  const second = doc.addPage([300, 400]);
  second.drawImage(image, {x: 30, y: 20, width: 80, height: 40});
  second.drawText("Next page", {x: 30, y: 300, size: 12});
  doc.addPage([300, 400]).drawImage(image, {x: 30, y: 340, width: 80, height: 40});

  const semantic = PdfDocument.load(doc.save()).toSemanticAst();
  expect(semantic.map(node => "text" in node ? node.text : node.kind)).toEqual([
    "image", "Before", "image", "After", "Next page", "image", "image",
  ]);
  expect(semantic.filter(node => node.kind === "image")).toMatchObject([
    {pageIndex: 0, imageIndex: 1, bbox: [30, 340, 110, 380]},
    {pageIndex: 0, imageIndex: 0, bbox: [30, 220, 110, 260]},
    {pageIndex: 1, imageIndex: 0, bbox: [30, 20, 110, 60]},
    {pageIndex: 2, imageIndex: 0, bbox: [30, 340, 110, 380]},
  ]);
});
