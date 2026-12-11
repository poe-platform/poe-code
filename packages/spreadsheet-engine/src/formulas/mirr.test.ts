import { expect, it } from "vitest";
import type { CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each([
  ['{-20;5;"Hello";TRUE;FALSE;5}', Math.sqrt(11 / 20) - 1],
  ['{-20,5,"Hello",TRUE,FALSE,5}', Math.sqrt(11 / 20) - 1],
  ["{-20;5;5}", Math.sqrt(11 / 20) - 1],
  ['{-20;5;TRUE;0;FALSE;5}', Math.cbrt(12.2 / 20) - 1],
  ["{-100;TRUE}", "#DIV/0!"],
  ["{-20;-5}", "#DIV/0!"],
  ["{5;5}", "#DIV/0!"],
  ["{-20;TRUE;#DIV/0!;5}", "#DIV/0!"],
  ["{-20;FALSE;#N/A;5}", "#N/A"]
] as const)("filters MIRR array cash flows without losing periods or errors: %s", (flows, expected) => {
  const formula = `=MIRR(${flows},0.1,0.2)`;
  const book: Workbook = { dateSystem: "1900", sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] };
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[0]).toMatchObject({ formula,
    value: typeof expected === "number" ? { kind: "number", value: expect.closeTo(expected, 13) } : { kind: "error", value: expected }
  });
});

it.each([
  [{ kind: "blank" }, Math.sqrt(11 / 20) - 1],
  [{ kind: "number", value: 0 }, Math.cbrt(12.2 / 20) - 1],
  [{ kind: "error", value: "#DIV/0!" }, "#DIV/0!"],
  [{ kind: "error", value: "#N/A" }, "#N/A"]
] as const)("filters MIRR range cash flows while retaining %j", (middle, expected) => {
  const values: CellValue[] = [
    { kind: "number", value: -20 }, { kind: "number", value: 5 },
    { kind: "string", value: "Hello" }, { kind: "boolean", value: true },
    { kind: "boolean", value: false }, { kind: "string", value: "99" },
    middle, { kind: "number", value: 5 }
  ];
  const formula = "=MIRR(A1:A9,0.1,0.2)";
  const book: Workbook = { dateSystem: "1900", sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 1, formula, value: { kind: "blank" } },
    ...values.map((value, row) => ({ row, column: 0, value }))
  ] }] };
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[0]).toMatchObject({ formula,
    value: typeof expected === "number" ? { kind: "number", value: expect.closeTo(expected, 13) } : { kind: "error", value: expected }
  });
});
