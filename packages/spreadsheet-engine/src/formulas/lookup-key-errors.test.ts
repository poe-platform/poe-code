import { describe, expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

describe.each(["VLOOKUP", "HLOOKUP"])("%s lookup keys", name => {
  describe.each([",FALSE", ",TRUE", ""])("range lookup %s", mode => {
    it.each([
      ["=1/0", { kind: "error", value: "#DIV/0!" }],
      ['=VALUE("invalid")', { kind: "error", value: "#VALUE!" }],
      ['="SKU999"', mode === ",FALSE" ? { kind: "error", value: "#N/A" } : { kind: "number", value: 20 }],
      ['="SKU002"', { kind: "number", value: 20 }],
      ['="#DIV/0!"', { kind: "error", value: "#N/A" }]
    ])("propagates errors and distinguishes text keys from errors: %s", (formula, expected) => {
      const vertical = name === "VLOOKUP";
      const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Lookup", cells: [
        { row: 0, column: 0, value: { kind: "string", value: "SKU001" } },
        { row: vertical ? 1 : 0, column: vertical ? 0 : 1, value: { kind: "string", value: "SKU002" } },
        { row: vertical ? 0 : 1, column: vertical ? 1 : 0, value: { kind: "number", value: 10 } },
        { row: 1, column: 1, value: { kind: "number", value: 20 } },
        { row: 0, column: 4, value: { kind: "blank" }, formula },
        { row: 0, column: 5, value: { kind: "blank" }, formula: `=${name}(E1,A1:B2,2${mode})` },
        { row: 0, column: 6, value: { kind: "blank" }, formula: '=IFNA(F1,"Missing")' }
      ] }] }, {
        own() {}, signal: new AbortController().signal,
        environment: { env: {}, locale: "C", timezone: "UTC" },
        limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
      }, true);
      expect(book.sheets[0]!.cells.find(cell => cell.column === 5)?.value).toEqual(expected);
      expect(book.sheets[0]!.cells.find(cell => cell.column === 6)?.value).toEqual(
        expected.value === "#N/A" ? { kind: "string", value: "Missing" } : expected
      );
    });
  });
});
