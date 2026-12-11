import { describe, expect, it } from "vitest";
import type { CellValue } from "@poe-code/spreadsheet-ast";
import { recalculateWorkbook } from "./evaluator.js";

for (const name of ["COUNTIF", "COUNTIFS"]) {
  for (const referenced of [false, true]) {
    describe(`${name} with ${referenced ? "referenced" : "literal"} criteria`, () => {
      it.each([
        ["*Brown", 2], ["=*Brown", 2], ["<>*Brown", 1],
        ["=Alice", 1], ["<>Alice", 2],
        ["*bRoWn", 2], ["=*bRoWn", 2], ["<>*bRoWn", 1],
        ["Mr?. Brown", 1], ["=Mr?. Brown", 1], ["<>Mr?. Brown", 2],
        ["Mr.", 0], ["=Mr.", 0], ["<>Mr.", 3],
        ["<*Brown", 0], ["<=*Brown", 0], [">*Brown", 3], [">=*Brown", 3]
      ])("matches names using %s", (criterion, expected) => {
        check(["Mr. Brown", "Mrs. Brown", "Alice"].map(value => ({ kind: "string", value })), criterion, expected);
      });

      it.each([
        ["~*", 1], ["=~*", 1], ["<>~*", 4],
        ["~?", 1], ["=~?", 1], ["<>~?", 4],
        ["~~", 1], ["=~~", 1], ["<>~~", 4]
      ])("matches escaped wildcard criteria %s", (criterion, expected) => {
        check(["*", "?", "~", "Alice", "**"].map(value => ({ kind: "string", value })), criterion, expected);
      });

      it.each([
        ["*", 3], ["=*", 3], ["<>*", 5],
        ["?", 1], ["=?", 1], ["<>?", 7],
        ["2", 2], ["=2", 2], ["<>2", 7], [">1", 1],
        ["TRUE", 1], ["=TRUE", 1], ["<>TRUE", 7],
        ["", 2], ["=", 1], ["<>", 7]
      ])("preserves mixed value handling for %s", (criterion, expected) => {
        check([
          { kind: "number", value: 2 }, { kind: "string", value: "2" },
          { kind: "boolean", value: true }, { kind: "boolean", value: false },
          { kind: "blank" }, { kind: "string", value: "" },
          { kind: "error", value: "#N/A" }, { kind: "string", value: "Alice" }
        ], criterion, expected);
      });

      function check(values: CellValue[], criterion: string, expected: number): void {
        const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Names", cells: [
          ...values.map((value, row) => ({ row, column: 0, value })),
          { row: 0, column: 1, value: { kind: "string", value: criterion } },
          { row: 0, column: 2, value: { kind: "blank" },
            formula: `=${name}(A1:A${values.length},${referenced ? "B1" : `"${criterion}"`})` }
        ] }] }, {
          own() {}, signal: new AbortController().signal,
          environment: { env: {}, locale: "C", timezone: "UTC" },
          limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
        }, true);
        expect(book.sheets[0]!.cells.find(cell => cell.column === 2)?.value).toEqual({ kind: "number", value: expected });
      }
    });
  }
}
