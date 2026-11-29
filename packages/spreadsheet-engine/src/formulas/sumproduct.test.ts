import { expect, it } from "vitest";
import type { Cell, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 2, operations: 10000 },
  own() {}
};

const cases = [
  ['D!C2:C8,D!D2:D8', 72.25],
  ['(D!B2:B8="North")*D!C2:C8', 27],
  ['--(D!B2:B8="North"),D!C2:C8', 27],
  ['(D!B2:B8="North")*(D!C2:C8>5)', 2],
  ['D!C2:C8*D!D2:D8', 72.25],
  ['(D!C2:C8>5)*1', 4],
  ['D!C2:C8*2', 100],
  ['D!C2:C8^2', 734],
  ['D!C2:C8*2,D!D2:D7', '#VALUE!'],
  ['D!C2:C8/0', '#DIV/0!']
] as const;

for (const name of ['SUMPRODUCT', 'ODF.SUMPRODUCT']) {
  for (const row of [1, 20]) {
    it.each(cases)(`${name} evaluates %s as an array at row ${row + 1}`, (args, expected) => {
      const data: Cell[] = [];
      const regions = ['North', 'South', 'North', 'East', 'South', 'West', 'North'];
      const quantities = [10, 20, 5, 7, 0, -4, 12];
      const prices = [1.5, 0.25, 10, 1.75, 3, 2.5, 0];
      for (let index = 0; index < regions.length; index++) {
        data.push(
          { row: index + 1, column: 1, value: { kind: 'string', value: regions[index]! } },
          { row: index + 1, column: 2, value: { kind: 'number', value: quantities[index]! } },
          { row: index + 1, column: 3, value: { kind: 'number', value: prices[index]! } }
        );
      }
      const book: Workbook = { sheets: [
        { id: 'f', name: 'F', cells: [{ row, column: 1, formula: `=${name}(${args})`, formulaDirty: true, value: { kind: 'blank' } }] },
        { id: 'd', name: 'D', cells: data }
      ] };
      expect(recalculateWorkbook(book, context).sheets[0]!.cells[0]!.value).toEqual({
        kind: typeof expected === 'number' ? 'number' : 'error', value: expected
      });
    });
  }
}
