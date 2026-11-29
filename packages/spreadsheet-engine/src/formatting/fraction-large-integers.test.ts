import { expect, it } from "vitest";
import { formatText } from "./number-format.js";
import type { CapabilityContext } from "../contracts.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 1000, sheets: 10, operations: 100, workbookWork: 100000 }, own() {}
};
const host = { context, book: {}, tick() { context.signal.throwIfAborted(); } };

it.each<[number, string, string]>([
  [1e15, "# ?/?", "1000000000000000    "],
  [9007199254740991, "# ?/?", "9007199254740991    "],
  [9007199254740992, "# ?/?", "9007199254740992    "],
  [9007199254740994, "# ?/?", "9007199254740994    "],
  [1e16, "# ?/?", "10000000000000000    "],
  [-1e16, "# ?/?", "-10000000000000000    "],
  [1e20, "# ?/?", "100000000000000000000    "],
  [1e21, "# ?/?", "1000000000000000000000    "],
  [1e30, "# ?/?", "1000000000000000019884624838656    "],
  [1e16, "# ??/??", "10000000000000000      "],
  [1e16, "# ?/8", "10000000000000000    "],
  [1e16, "# 0/8", "10000000000000000 0/8"],
  [2.5, "# ?/?", "2 1/2"],
  [0.5, "# ?/?", "1/2"],
  [0.99, "# ?/?", "1    "]
])("formats %s with mixed fraction pattern %s", (value, pattern, expected) => {
  expect(formatText({ kind: "number", value }, pattern, host)).toEqual({ kind: "string", value: expected });
});

it("still enforces the output budget for large mixed fractions", () => {
  expect(() => formatText({ kind: "number", value: 1e20 }, "# ?/?", {
    ...host, context: { ...context, limits: { ...context.limits, outputBytes: 20 } }
  })).toThrow("text limit exceeded");
});
