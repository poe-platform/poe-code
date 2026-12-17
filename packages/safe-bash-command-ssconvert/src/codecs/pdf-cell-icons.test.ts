import { expect, it } from "vitest";
import { PdfDocument } from "@poe-code/pdf-ast";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { writePdf, type PdfCellIcon } from "./pdf.js";

it("paints supplied cell icon paths in their own colors and preserves showValue", async () => {
  const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" } };
  const icon: PdfCellIcon = { showValue: false, paths: [
    { points: [[0, 0], [1, 0], [0.5, 1]], color: [0, 0, 1] },
    { points: [[0.4, 0.1], [0.6, 0.1], [0.5, 0.3]], color: [1, 1, 1] }
  ] };
  const bytes = await writePdf({ sheets: [{ id: "sheet", name: "Sheet", cells: [
    { row: 0, column: 0, value: { kind: "number", value: 42 } },
    { row: 1, column: 0, value: { kind: "number", value: 17 } }
  ] }] }, [], context, { icons: new Map([["sheet", new Map([["0:0", icon], ["1:0", { direction: "up", showValue: true }]])]]) });
  const document = PdfDocument.load(bytes), display = document.getPage(0).evaluateDisplayList();
  const paths = display.paths.filter(path => path.fillColor);
  expect(paths).toHaveLength(3);
  expect(paths[0]!.fillColor).toMatchObject({ r: 0, g: 0, b: 1 });
  expect(paths[1]!.fillColor).toMatchObject({ r: 1, g: 1, b: 1 });
  expect(paths[0]!.segments.filter(segment => "x" in segment)).toHaveLength(3);
  expect(document.extractText()).toContain("17");
  expect(document.extractText()).not.toContain("42");
});
