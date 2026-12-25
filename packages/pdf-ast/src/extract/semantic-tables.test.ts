import {expect, it} from "vitest";
import {PdfDocument} from "../document.js";
import {buildSemanticAstFromPages} from "./semantic-ast.js";

it.each([
  {name: "table only", before: false, after: false, reverse: false},
  {name: "paragraph before", before: true, after: false, reverse: false},
  {name: "paragraph after", before: false, after: true, reverse: false},
  {name: "surrounding paragraphs", before: true, after: true, reverse: false},
  {name: "reversed paint order", before: true, after: true, reverse: true},
])("keeps a table in reading order: $name", ({before, after, reverse}) => {
  const doc = PdfDocument.create();
  const page = doc.addPage([300, 400]);
  const text: [string, number, number][] = [
    ["Name", 30, 270], ["Value", 160, 270],
    ["Alpha", 30, 240], ["One", 160, 240],
  ];
  if (before) text.unshift(["Before", 30, 340]);
  if (after) text.push(["After", 30, 140]);
  for (const [label, x, y] of reverse ? text.reverse() : text) page.drawText(label, {x, y, size: 12});

  const loaded = PdfDocument.load(doc.save());
  expect(loaded.getPage(0).extractTables()).toMatchObject([{headers: ["Name", "Value"], rows: [["Alpha", "One"]]}]);
  expect(loaded.toSemanticAst()).toEqual([
    ...(before ? [{kind: "paragraph", text: "Before"}] : []),
    {kind: "table", headers: ["Name", "Value"], rows: [["Alpha", "One"]]},
    ...(after ? [{kind: "paragraph", text: "After"}] : []),
  ]);
});

it("orders images and tables together, including pages without surrounding text", () => {
  const doc = PdfDocument.create();
  for (const heading of [false, true]) {
    const page = doc.addPage([300, 400]);
    page.drawText("Name", {x: 30, y: 270, size: 12});
    page.drawText("Value", {x: 160, y: 270, size: 12});
    page.drawText("Alpha", {x: 30, y: 240, size: 12});
    page.drawText("One", {x: 160, y: 240, size: 12});
    const image = {width: 1, height: 1, data: new Uint8Array([255, 0, 0, 255])};
    page.drawImage(image, {x: 30, y: 180, width: 30, height: 30});
    page.drawImage(image, {x: 30, y: 320, width: 30, height: 30});
    if (heading) page.drawText("After", {x: 30, y: 80, size: 24});
  }
  const loaded = PdfDocument.load(doc.save());
  const nodes = loaded.toSemanticAst();
  expect(nodes.map(node => "text" in node ? node.text : node.kind)).toEqual([
    "image", "table", "image", "image", "table", "image", "After",
  ]);
  expect(nodes.at(-1)).toEqual({kind: "heading", level: 1, text: "After"});
  expect(nodes.filter(node => node.kind === "image").map(node => [node.pageIndex, node.imageIndex])).toEqual([
    [0, 1], [0, 0], [1, 1], [1, 0],
  ]);
  // The builder must also drain tables and images in order without text anchors.
  const pages = [loaded.getPage(0), loaded.getPage(1)];
  expect(buildSemanticAstFromPages(
    loaded.extractPages({mode: "logical"}).map(page => ({...page, blocks: []})),
    new Map(pages.map(page => [page.index, page.extractTables()])),
    pages.map(page => page.getDisplayList()),
  ).map(node => node.kind)).toEqual(["image", "table", "image", "image", "table", "image"]);
});

it("preserves column and rotated text reading order when inserting tables", () => {
  const doc = PdfDocument.create();
  const columns = doc.addPage([600, 600]);
  for (const [text, x, y] of [
    ["Left first", 30, 520], ["Left next", 30, 506], ["Left last", 30, 492],
    ["Right first", 330, 514], ["Right next", 330, 500], ["Right last", 330, 486],
  ] as const) columns.drawText(text, {x, y, size: 12});
  const rotated = doc.addPage([600, 600]);
  rotated.drawText("Before", {x: 30, y: 520, size: 12});
  rotated.drawText("After", {x: 30, y: 140, size: 12});
  rotated.drawText("Rotated", {x: 300, y: 400, size: 12, rotateRadians: Math.PI / 2});
  for (const page of [columns, rotated]) {
    page.drawText("Name", {x: 30, y: 270, size: 12});
    page.drawText("Value", {x: 160, y: 270, size: 12});
    page.drawText("Alpha", {x: 30, y: 240, size: 12});
    page.drawText("One", {x: 160, y: 240, size: 12});
  }
  const nodes = PdfDocument.load(doc.save()).toSemanticAst();
  expect(nodes.map(node => "text" in node ? node.text : node.kind)).toEqual([
    "Left first Left next Left last", "Right first Right next Right last", "table",
    "Before", "table", "After", "Rotated",
  ]);
});
