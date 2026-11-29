import { expect, it } from "vitest";
import { createEngine } from "@poe-code/spreadsheet-engine";
import { csvFormat } from "./index.js";

it("preserves two decimal places for percentages in mixed CSV columns", async () => {
  const engine = createEngine({ formats: [csvFormat] });
  try {
    const book = await engine.readWorkbook({ kind: "stream", filename: "rates.csv", source: [
      new TextEncoder().encode("key,value\ntax rate,12.5%\nfee rate,0.5%\ndiscount,5%\nregion,EU\n")
    ] }, {}, { signal: new AbortController().signal });
    const values = book.sheets[0]!.cells.filter(cell => cell.column === 1);
    expect(values.slice(1, 4)).toMatchObject([
      { value: { kind: "number", value: 0.125 }, format: "0.00%", inferredValueFormat: "0.00%" },
      { value: { kind: "number", value: 0.005 }, format: "0.00%", inferredValueFormat: "0.00%" },
      { value: { kind: "number", value: 0.05 }, format: "0.00%", inferredValueFormat: "0.00%" }
    ]);
    expect(values[4]!.value).toEqual({ kind: "string", value: "EU" });
  } finally { await engine.dispose(); }
});
