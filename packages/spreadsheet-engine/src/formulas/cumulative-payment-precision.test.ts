import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";
import cases from "./cumulative-payment-cases.json" with { type: "json" };

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 10, sheets: 1, operations: 100, workbookWork: 10000 }
};

function calculate(name: string, args: readonly number[], capability = context) {
  return recalculateWorkbook({ sheets: [{ id: "s", name: "Loan", cells: [{
    row: 0, column: 0, formula: `=${name}(${args.join(",")})`, value: { kind: "blank" }
  }] }] }, capability, true).sheets[0]!.cells[0]!.value;
}

// Exact rational geometric sums, independently checked against 120-digit Decimal.
// Use relative errors: an absolute tolerance would accept zero for the tiny principal.
it.each(cases)("allocates the loan without cancellation: $arguments", ({ arguments: args, principal, interest }) => {
  for (const [name, expected] of [["CUMPRINC", principal], ["CUMIPMT", interest]] as const) {
    const result = calculate(name, args);
    expect(result.kind).toBe("number");
    if (result.kind === "number") expect(Math.abs((result.value - expected) / expected)).toBeLessThan(2e-14);
  }
});

it.each([1e-20, 1e-12, .01, 7, 1e300])("keeps two-payment allocations accurate at rate %s", rate => {
  for (const timing of [0, 1]) {
    // For two payments the balance after payment one is pv*(1+r)/(2+r),
    // or pv/(2+r) for advance payments. Interest is rate times those balances.
    const interest = timing === 1 ? -100 * (rate / (2 + rate)) : -100 * rate * (2 - 1 / (2 + rate));
    for (const [name, expected] of [["CUMPRINC", -100], ["CUMIPMT", interest]] as const) {
      const result = calculate(name, [rate, 2, 100, 1, 2, timing]);
      expect(result.kind).toBe("number");
      if (result.kind === "number") expect(Math.abs((result.value - expected) / expected)).toBeLessThan(2e-14);
    }
  }
  expect(calculate("CUMIPMT", [rate, 2, 100, 1, 1, 1])).toEqual({ kind: "number", value: 0 });
});

it.each(["CUMPRINC", "CUMIPMT"])("retains cancellation and work limits for %s", name => {
  const args = [7, 1000000, 8000, 1, 1000000, 0];
  const reason = new Error("cancel loan calculation");
  expect(() => calculate(name, args, { ...context, signal: AbortSignal.abort(reason) })).toThrow(reason);
  expect(() => calculate(name, args, { ...context, limits: { ...context.limits, workbookWork: 100 } }))
    .toThrow("ssconvert workbook work limit exceeded");
});
