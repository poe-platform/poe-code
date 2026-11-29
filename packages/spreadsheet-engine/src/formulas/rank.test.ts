import { describe, expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

describe.each(["RANK", "RANK.AVG"])("%s", name => {
  it.each([undefined, 0, 1])("requires membership and preserves ties (order %s)", order => {
    const numbers = [65, 90, 130, 70, 85, 120];
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Bids", cells: [
      ...[70, 85, 85, 120].map((value, row) => ({ row, column: 0, value: { kind: "number" as const, value } })),
      ...numbers.map((value, row) => ({ row, column: 1, value: { kind: "blank" as const },
        formula: `=${name}(${value},A1:A4${order === undefined ? "" : `,${order}`})` }))
    ] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    expect(book.sheets[0]!.cells.filter(cell => cell.column === 1).map(cell => cell.value)).toEqual([
      ...Array.from({ length: 3 }, () => ({ kind: "error", value: "#N/A" })),
      { kind: "number", value: order === 1 ? 1 : 4 },
      { kind: "number", value: name === "RANK.AVG" ? 2.5 : 2 },
      { kind: "number", value: order === 1 ? 4 : 1 }
    ]);
  });
});
