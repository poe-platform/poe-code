import { describe, expect, it } from "vitest";
import { PdfDocument } from "../document.js";

function tableDocument(rows: string[][], ruled: boolean, anchors = [30, 160, 260]): PdfDocument {
  const doc = PdfDocument.create();
  const page = doc.addPage([400, 400]);
  const bottom = 340 - (rows.length - 1) * 16;
  for (const [rowIndex, row] of rows.entries()) {
    for (const [column, text] of row.entries()) {
      if (text) page.drawText(text, { x: anchors[column]!, y: 340 - rowIndex * 16, size: 8 });
    }
  }
  if (ruled) {
    for (const x of [anchors[0]! - 10, ...anchors.slice(1, rows[0]!.length).map(x => x - 5), 350]) {
      page.drawLine({ x1: x, y1: bottom - 5, x2: x, y2: 352, stroke: { r: 0, g: 0, b: 0 } });
    }
    for (let index = 0; index <= rows.length; index++) {
      page.drawLine({ x1: 20, y1: 352 - index * 16, x2: 350, y2: 352 - index * 16, stroke: { r: 0, g: 0, b: 0 } });
    }
  }
  // Nearby, aligned prose must not become a leading or trailing table row.
  page.drawText("Introduction", { x: 30, y: 372, size: 8 });
  page.drawText("Conclusion", { x: 30, y: bottom - 32, size: 8 });
  return PdfDocument.load(doc.save());
}

describe.each([false, true])("sparse tables (ruled: %s)", ruled => {
  it.each([
    { name: "dense control", rows: [["Name", "Value"], ["Alpha", "One"]] },
    { name: "empty right cell", rows: [["Name", "Value"], ["Solo", ""], ["Alpha", "One"]] },
    { name: "empty left cell", rows: [["Name", "Value"], ["", "Solo"], ["Alpha", "One"]] },
    { name: "consecutive sparse rows", rows: [["Name", "Value"], ["Solo", ""], ["", "Other"], ["Last", ""], ["Alpha", "One"]] },
    { name: "empty middle control", rows: [["Name", "Value", "Note"], ["Alpha", "", "End"], ["Beta", "Two", "Fin"]] },
    { name: "only middle cell", rows: [["Name", "Value", "Note"], ["", "Solo", ""], ["Beta", "Two", "Fin"]] },
  ])("retains $name and every visible label in the semantic AST", ({ rows }) => {
    const doc = tableDocument(rows, ruled);
    expect(doc.extractTables()).toMatchObject([{ headers: rows[0], rows: rows.slice(1) }]);
    const semantic = doc.toSemanticAst();
    expect(semantic.filter(node => node.kind === "table")).toEqual([{ kind: "table", headers: rows[0], rows: rows.slice(1) }]);
    for (const label of rows.flat().filter(Boolean)) {
      expect(doc.extractText()).toContain(label);
      expect(JSON.stringify(semantic)).toContain(label);
    }
    expect(semantic).toContainEqual({ kind: "paragraph", text: "Introduction" });
    expect(semantic).toContainEqual({ kind: "paragraph", text: "Conclusion" });
  });
});

it.each([
  { name: "left", rows: [["Name", "Value"], ["Alpha", "One"], ["Solo", ""]] },
  { name: "right", rows: [["Name", "Value"], ["Alpha", "One"], ["", "Solo"]] },
  { name: "only body row", rows: [["Name", "Value"], ["", "Solo"]] },
])("retains a sparse trailing $name cell inside a ruled table", ({ rows }) => {
  const doc = tableDocument(rows, true);
  expect(doc.extractTables()).toMatchObject([{ headers: rows[0], rows: rows.slice(1) }]);
  expect(doc.toSemanticAst()).toContainEqual({ kind: "table", headers: rows[0], rows: rows.slice(1) });
});

it("keeps sparse cells on the correct side of a rule between close anchors", () => {
  const rows = [["ID", "Val"], ["", "R"], ["L", ""], ["A", "B"]];
  const doc = tableDocument(rows, true, [30, 54]);
  expect(doc.extractTables()).toMatchObject([{ headers: rows[0], rows: rows.slice(1) }]);
});

it("uses the column rule when an indented sparse cell is closer to the next anchor", () => {
  const doc = PdfDocument.create();
  const page = doc.addPage([100, 100]);
  page.drawText("ID", { x: 30, y: 80, size: 8 });
  page.drawText("Val", { x: 54, y: 80, size: 8 });
  page.drawText("I", { x: 44, y: 64, size: 8 });
  page.drawText("A", { x: 30, y: 48, size: 8 });
  page.drawText("B", { x: 54, y: 48, size: 8 });
  page.drawLine({ x1: 49, y1: 40, x2: 49, y2: 92, stroke: { r: 0, g: 0, b: 0 } });
  expect(doc.extractTables()).toMatchObject([{ headers: ["ID", "Val"], rows: [["I", ""], ["A", "B"]] }]);
});

it("preserves trailing single-column text outside a whitespace table", () => {
  const doc = tableDocument([["Name", "Value"], ["Alpha", "One"], ["Prose", ""]], false);
  expect(doc.extractTables()).toMatchObject([{ headers: ["Name", "Value"], rows: [["Alpha", "One"]] }]);
  expect(doc.toSemanticAst()).toContainEqual({ kind: "paragraph", text: "Prose" });
});

it("does not classify single-column prose as a table", () => {
  const doc = tableDocument([["First"], ["Second"], ["Third"]], false);
  expect(doc.extractTables()).toEqual([]);
  const semantic = JSON.stringify(doc.toSemanticAst());
  for (const label of ["First", "Second", "Third"]) expect(semantic).toContain(label);
});
