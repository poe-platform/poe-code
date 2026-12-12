import { expect, it } from "vitest";
import { BiffFormulaWriter } from "./biff-write-formulas.js";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 2, operations: 1000 } };

it.each([7, 8] as const)("rejects table column formulas that BIFF%i cannot preserve", revision => {
  const writer = new BiffFormulaWriter({ sheets: [{ id: "s", name: "Report", cells: [] }] }, revision, context);
  expect(() => writer.compile("=SUM(PaidInvoices[Revenue])", "s", 0, 0)).toThrow("table column reference");
});

it.each([7, 8] as const)("rejects function invocation formulas that BIFF%i cannot preserve", revision => {
  const writer = new BiffFormulaWriter({ sheets: [{ id: "s", name: "Report", cells: [] }] }, revision, context);
  expect(() => writer.compile("=LAMBDA(x,x+1)(2)", "s", 0, 0)).toThrow(expect.objectContaining({
    code: "unsupported-feature", message: "Unsupported ssconvert feature: function invocation in BIFF output"
  }));
});
