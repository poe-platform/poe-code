import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readBiff } from "./biff.js";

const original = readFileSync(new URL("../../safe-bash-command-soffice/src/fixtures/44010-SingleChart.xls", import.meta.url));
it.each([0, 1, 2])("imports the BIFF line chart and preserves tab visibility %i", async visibility => {
  const input = new Uint8Array(original); input[5705] = visibility;
  const diagnostics: string[] = [];
  const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }, async diagnostic(d: { code: string }) { diagnostics.push(d.code); } };
  for (const source of [input, { size: input.length, async read(offset: number, length: number) { return input.subarray(offset, offset + length); } }]) {
    const book = await readBiff(source, context);
    expect(book.sheets.map(s => s.name)).toEqual(["auto_1", "Graph2"]);
    expect(book.sheets[1]!.visibility).toBe(["visible", "hidden", "very-hidden"][visibility]);
    const chart = book.sheets[1]!.unsupportedRecords?.find(r => r.kind === "chart-sheet");
    expect(chart).toBeDefined();
    expect(JSON.stringify(chart)).toContain("lineChart");
    expect(JSON.stringify(chart)).toContain("TEST");
    expect(JSON.stringify(chart)).toContain('"name":"dispBlanksAs"');
    expect(JSON.stringify(chart)).toContain('"attributes":{"val":"gap"}');
    expect(JSON.stringify(chart)).toContain("'auto_1'!$C$2:$C$10");
    expect(JSON.stringify(chart)).toContain("'auto_1'!$D$2:$D$10");
    expect(diagnostics).not.toContain("biff-chart-loss");
    expect(book.unsupportedRecords?.some(r => r.kind === "non-worksheet")).toBe(false);
  }
});

it.each(["C0C0C0", "FF0000"])("preserves the plot fill %s in its own shape properties", async color => {
  const input = new Uint8Array(original);
  if (color === "FF0000") { input.set([255, 0, 0], 13107); input[13119] = 10; }
  const book = await readBiff(input, { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" } });
  const chart = book.sheets[1]!.unsupportedRecords!.find(r => r.kind === "chart-sheet")!;
  expect(JSON.stringify(chart)).toContain(JSON.stringify({ name: "spPr", namespace: "http://schemas.openxmlformats.org/drawingml/2006/chart",
    attributes: {}, children: [{ name: "solidFill", namespace: "http://schemas.openxmlformats.org/drawingml/2006/main", attributes: {},
      children: [{ name: "srgbClr", namespace: "http://schemas.openxmlformats.org/drawingml/2006/main", attributes: { val: color }, children: [], text: "" }], text: "" }], text: "" }));
});

it.each([[13115, 2], [13117, 1], [13071, 0x45]])("reports unsupported area formatting at offset %i instead of discarding it", async (offset, value) => {
  const input = new Uint8Array(original); input[offset] = value;
  const book = await readBiff(input, { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" } });
  expect(book.unsupportedRecords?.filter(r => r.kind === "non-worksheet")).toContainEqual({ source: "biff", kind: "non-worksheet", disposition: "dropped", data: { name: "Graph2", type: 0x20 } });
});

it("retains an explicit unfilled plot area", async () => {
  const input = new Uint8Array(original); input[13115] = 0;
  const book = await readBiff(input, { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" } });
  const chart = book.sheets[1]!.unsupportedRecords!.find(r => r.kind === "chart-sheet")!;
  expect(JSON.stringify(chart)).toContain('"name":"noFill"');
});
