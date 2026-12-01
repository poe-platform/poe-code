import { expect, it } from "vitest";
import { formatText } from "./number-format.js";
import type { CapabilityContext } from "../contracts.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 1000, sheets: 10, operations: 100, workbookWork: 100000 }, own() {}
};
const host = { context, book: {}, tick() { context.signal.throwIfAborted(); } };

// Scientific controls from Apache POI NumberFormatApproxTests.xlsx, including
// its cached positive/negative exponents and decimal mantissas.
it.each<[number, string, string]>([
  [123456.789, '|0|e-|0|', '|1|e|5|'],
  [123456.789, '|0|e+|0|', '|1|e|+5|'],
  [.0000123456789, '|0|e-|0|', '|1|e|-5|'],
  [.0000123456789, '|0|e+|0|', '|1|e|-5|'],
  [123456.789, '|0.0|e-|0|', '|1.2|e|5|'],
  [.0000123456789, '|0.0|e-|0|', '|1.2|e|-5|'],
  [-123456.789, '|0.0|e+|0|', '-|1.2|e|+5|'],
  [1.2345678e142, '|#.#|e+|0000|', '|1.2|e|+0142|'],
  [0, '|0.0|e+|00|', '|0.0|e|+00|'],
  [123456.789, '"|"0E-0"|"', '|1E5|'],
  [123456.789, '"|"0.0"|"E+"|"00"|"', '|1.2|E|+05|'],
  [.0000123456789, '"|"0.0"|"E+"|"00"|"', '|1.2|E|-05|'],
  [123456.789, '0"e/".0E+"/e"00', '1e/.2E/e+05'],
  [12, '0"e"0', '1e2'],
  [12, '0"/"0', '1/2'],
  [12, '0\\e0', '1e2']
])('preserves scientific literals for %s with %s', (value, pattern, expected) => {
  expect(formatText({ kind: "number", value }, pattern, host)).toEqual({ kind: "string", value: expected });
});

it("preserves Unicode minus signs inside exponent literals", () => {
  expect(formatText({ kind: "number", value: -.000012 }, '|0.0|e+|00|', { ...host, unicodeMinus: true }))
    .toEqual({ kind: "string", value: '−|1.2|e|−05|' });
});

it.each<[number, string, string]>([
  [314159, '0E+" "0', '3E+ 5'],
  [.0000314159, '0E+" "0', '3E- 5'],
  [314159, '0E+\\ 0', '3E+ 5'],
  [.0000314159, '0E+\\ 0', '3E- 5'],
  [314159, '0E-" "0', '3E 5'],
  [.0000314159, '0E-" "0', '3E- 5'],
  [-314159, '"|"0"|"e+" "00"|"', '-|3|e+ 05|'],
  [314159, '0.000\\ 000\\ E+\\ 0', '3.141 590 E+ 5'],
  [314159, '0E+0', '3E+5'],
  [.0000314159, '0E-0', '3E-5'],
  [314159, '0E-0', '3E5'],
  [0, '0e+" "00', '0e+ 00']
])('preserves Calc exponent sign position for %s with %s', (value, pattern, expected) => {
  expect(formatText({ kind: "number", value }, pattern, { ...host, rounding: "decimal" }))
    .toEqual({ kind: "string", value: expected });
});

it("counts embedded scientific literals toward the output budget", () => {
  expect(() => formatText({ kind: "number", value: 123456.789 }, '|0|e-|0|', {
    ...host, context: { ...context, limits: { ...context.limits, outputBytes: 6 } }
  })).toThrow("text limit exceeded");
});
