import { expect, it, vi } from "vitest";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Exact sums of C(n,j) p^j (1-p)^(n-j), independently calculated as fractions.
const boundaries = [
  [1, .5, 0, 1 / 2], [4, .5, 2, 11 / 16],
  [12, .5, 6, 2510 / 4096], [16, .5, 7, 26333 / 65536],
  [20, .5, 0, 1 / 1048576], [20, .5, 19, 1048575 / 1048576],
  [4, .25, 1, 189 / 256], [4, .75, 2, 67 / 256]
] as const;

function neighbor(value: number, direction: -1 | 1): number {
  const bits = new DataView(new ArrayBuffer(8));
  bits.setFloat64(0, value);
  bits.setBigUint64(0, bits.getBigUint64(0) + BigInt(direction));
  return bits.getFloat64(0);
}

it.each(boundaries)("selects the minimum binomial quantile for n=%s p=%s k=%s", (n, p, k, alpha) => {
  const probes = [neighbor(alpha, -1), alpha, neighbor(alpha, 1), alpha - 2 ** -24, alpha + 2 ** -24];
  const book: Workbook = { sheets: [{ id: "s", name: "S", cells: probes.flatMap((value, row) =>
    ["BINOM.INV", "CRITBINOM"].map((name, column) => ({ row, column,
      formula: `=${name}(${n},${p},${value})`, value: { kind: "blank" as const } }))) }] };
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells.map(cell => cell.value))
    .toEqual([k, k, k, k, k + 1, k + 1, k, k, k + 1, k + 1].map(value => ({ kind: "number", value })));
});

it("retains exact upper-tail input and tiny success probabilities", () => {
  const formulas = [
    "=R.QBINOM(0.5,1,0.5,FALSE)",
    "=R.QBINOM(0.49999999999999994,1,0.5,FALSE)",
    `=BINOM.INV(1,${Number.MIN_VALUE},${neighbor(1, -1)})`,
    "=BINOM.INV(1,0.1,0.9)",
    `=BINOM.INV(1,0.1,${neighbor(.9, -1)})`
  ];
  const book: Workbook = { sheets: [{ id: "s", name: "S", cells: formulas.map((formula, row) =>
    ({ row, column: 0, formula, value: { kind: "blank" } })) }] };
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells.map(cell => cell.value))
    .toEqual([0, 1, 0, 1, 0].map(value => ({ kind: "number", value })));
});

it.each([
  ["1024,0.5,0.5", 512], ["2048,0.5,0.5", 1024],
  ["100,1e-300,0.5", 0], ["100,0.9999999999999999,0.5", 100]
] as const)("keeps bounded exact evaluation and large-distribution fallback for %s", (args, expected) => {
  const book: Workbook = { sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, formula: `=BINOM.INV(${args})`, value: { kind: "blank" } }
  ] }] };
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[0]!.value)
    .toEqual({ kind: "number", value: expected });
});

it("keeps binomial quantile work cancellable and budgeted", () => {
  const book: Workbook = { sheets: [{ id: "s", name: "S", cells: [
    { row: 0, column: 0, formula: "=BINOM.INV(1000,0.5,0.5)", value: { kind: "blank" } }
  ] }] };
  expect(() => recalculateWorkbook(book, { ...context, limits: { ...context.limits, workbookWork: 100 } }, true))
    .toThrow("ssconvert workbook work limit exceeded");
  const controller = new AbortController(), signal = controller.signal;
  const check = signal.throwIfAborted.bind(signal);
  let checkpoints = 0;
  vi.spyOn(signal, "throwIfAborted").mockImplementation(() => {
    if (++checkpoints === 100) controller.abort(new Error("stop binomial evaluation"));
    check();
  });
  expect(() => recalculateWorkbook(book, { ...context, signal }, true)).toThrow("stop binomial evaluation");
});
