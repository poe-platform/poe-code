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
