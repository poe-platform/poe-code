import { expect, it } from "vitest";
import { recalculateWorkbook } from "./evaluator.js";

it.each([
  ['=COMPLEX(3,4)', "string", "3+4i"],
  ['=COMPLEX(3,4,"")', "string", "3+4i"],
  ['=COMPLEX(3,4,IF(TRUE,"","j"))', "string", "3+4i"],
  ['=COMPLEX(3,4,A1)', "string", "3+4i"],
  ['=COMPLEX(3,4,"i")', "string", "3+4i"],
  ['=COMPLEX(3,4,"j")', "string", "3+4j"],
  ['=COMPLEX(0,-1,"")', "string", "-i"],
  ['=COMPLEX(3,0,"")', "string", "3"],
  ['=IMABS(COMPLEX(3,4,""))', "number", 5],
  ['=COMPLEX(3,4,"I")', "error", "#VALUE!"],
  ['=COMPLEX(3,4,"J")', "error", "#VALUE!"],
  ['=COMPLEX(3,4,"k")', "error", "#VALUE!"],
  ['=COMPLEX(3,4," ")', "error", "#VALUE!"],
  ['=COMPLEX(3,4,0)', "error", "#VALUE!"],
  ['=COMPLEX(3,4,FALSE)', "error", "#VALUE!"],
  ['=COMPLEX(3,4,NA())', "error", "#N/A"]
] as const)("handles the complex suffix in %s", (formula, kind, value) => {
  const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet", cells: [
    { row: 0, column: 0, formula: '=IF(TRUE,"","j")', value: { kind: "blank" } },
    { row: 0, column: 1, formula, value: { kind: "blank" } }
  ] }] }, {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  }, true).sheets[0]!.cells.find(cell => cell.column === 1)!.value;
  expect(result).toEqual({ kind, value });
});
