import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readBiff } from "./biff.js";

const original = readFileSync(new URL("../../safe-bash-command-soffice/src/fixtures/44010-SingleChart.xls", import.meta.url));

it.each([0, 1, 2])("marks BIFF chart sheets as unrepresented even without a diagnostic callback (visibility %i)", async visibility => {
  const input = new Uint8Array(original);
      // Change the line-chart record to an unsupported pie chart.
      expect(input[13155]).toBe(0x18);
      input[13155] = 0x19;
  expect(input[5705]).toBe(0);
  input[5705] = visibility;
  const context = { signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" } };
  // Exercise both the buffered and range-backed public input forms.
  for (const source of [input, { size: input.length, async read(offset: number, length: number) {
    return input.subarray(offset, offset + length);
  } }]) {
    const book = await readBiff(source, context);
    expect(book.sheets.map(sheet => sheet.name)).toEqual(["auto_1", "Graph2"]);
    expect(book.sheets[1]!.visibility).toBe(["visible", "hidden", "very-hidden"][visibility]);
    expect(book.unsupportedRecords).toContainEqual({ source: "biff", kind: "non-worksheet", disposition: "dropped",
      data: { name: "Graph2", type: 0x20 } });
  }
});
