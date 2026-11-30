import { expect, it } from "vitest";
import { formatText } from "./number-format.js";
import type { CapabilityContext } from "../contracts.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 1000, sheets: 10, operations: 100, workbookWork: 100000 }, own() {}
};
const host = { context, book: {}, tick() { context.signal.throwIfAborted(); } };

it.each<[number, string, string]>([
  [0, '#', ''],
  [0, '?', ' '],
  [0, '#,##0', '0'],
  [0, '"-"#" Ft "', '- Ft '],
  [0.4, '"-"#" Ft "', '- Ft '],
  [1234, '#,###" Ft"', '1,234 Ft'],
  [.123456, '"format="000 ?/?', 'format=000 1/8'],
  [-.123456, '"format="000 ?/?', '-format=000 1/8'],
  [2, '"format="000 ?/?" units"', 'format=002     units'],
  [.5, '# ?/?" E/0"', '1/2 E/0'],
  [.123456, '"format="0.000E+00', 'format=1.235E-01'],
  [-.123456, '"format="0.000E+00" units"', '-format=1.235E-01 units'],
  [2, '0.000E+00" E/0"', '2.000E+00 E/0'],
  [0, '"format="0.000E+00', 'format=0.000E+00'],
  [-2, '0.0E+00;"("0.0E+00")"', '(2.0E+00)']
])('composes numeric literals for %s with %s', (value, pattern, expected) => {
  expect(formatText({ kind: "number", value }, pattern, host)).toEqual({ kind: "string", value: expected });
});

it("counts literals toward the output budget", () => {
  expect(() => formatText({ kind: "number", value: .5 }, '"prefix"# ?/?', {
    ...host, context: { ...context, limits: { ...context.limits, outputBytes: 8 } }
  })).toThrow("text limit exceeded");
});

for (const separator of ['" "', '"  "', '\\ ']) {
  const spaces = separator === '"  "' ? "  " : " ";
  it.each<[number, string]>([
    [1.2, `1${spaces}1/5`], [-1.2, `-1${spaces}1/5`],
    [.2, "1/5"], [2, `2${spaces}   `], [0, `0${spaces}   `]
  ])(`retains fraction separator ${separator} for %s`, (value, expected) => {
    expect(formatText({ kind: "number", value }, `#${separator}?/?`, host))
      .toEqual({ kind: "string", value: expected });
  });
}

it.each<[number, string, string]>([
  [0, '"-"#" Ft"', '- Ft'],
  [0, '#', ''],
  [0, '?', ' '],
  [0, '#,##0" Ft"', '0 Ft'],
  [0.4, '"-"#" Ft"', '- Ft'],
  [1234, '#,###" Ft"', '1,234 Ft'],
  [-1234, '#,###" Ft"', '-1,234 Ft']
])('omits zero only for optional integer placeholders: %s with %s', (value, pattern, expected) => {
  expect(formatText({ kind: "number", value }, pattern, host)).toEqual({ kind: "string", value: expected });
});
