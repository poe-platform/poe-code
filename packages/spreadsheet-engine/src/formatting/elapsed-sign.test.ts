import { expect, it } from "vitest";
import { formatText } from "./number-format.js";
import type { CapabilityContext } from "../contracts.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 1000, sheets: 10, operations: 100, workbookWork: 100000 }, own() {}
};
const host = { context, book: {}, tick() { context.signal.throwIfAborted(); } };

// Expected strings from Apache POI ElapsedFormatTests.xlsx's Excel caches.
it.each<[number, string, string]>([
  [-0.085462962962963, 's:m" @ hour "[hh]', '-4:3 @ hour 02'],
  [-0.085462962962963, 's" secs and "[m]" mins"', '-4 secs and 123 mins'],
  [-0.085462962962963, '"It was "[h]" [yes, "h"] hours and "mm:ss', '-It was 2 [yes, 2] hours and 03:04'],
  [-3.14159, 's:m" @ hour "[hh]', '-53:23 @ hour 75'],
  [-3.14159, 's" secs and "[m]" mins"', '-53 secs and 4523 mins'],
  [-3.14159, '"It was "[h]" [yes, "h"] hours and "mm:ss', '-It was 75 [yes, 75] hours and 23:53'],
  [0.085462962962963, 's:m" @ hour "[hh]', '4:3 @ hour 02'],
  [0, '"Time "[h]:mm:ss', 'Time 0:00:00'],
  [-0.085462962962963, '[h]:mm:ss', '-2:03:04'],
  [-0.085462962962963, '[m]:ss', '-123:04'],
  [-0.085462962962963, '[s]', '-7384'],
  [-1, '[h];"-Time "[h]', '-Time 24'],
  [-1, '[h];"("[h]")"', '(24)'],
  [-1, '[<0]"-Time "[h];[h]', '-Time 24'],
  [-0.000000001, '"Time "[s]', 'Time 0'],
  [-0.25 / 86400, '"Time "[s].000', 'Time 0.250'],
  [-1.9996 / 86400, '"Time "[s].000', '-Time 2.000'],
  [-1, 'yyyy-mm-dd', '1899-12-30']
])('formats elapsed sign for %s with %s', (value, pattern, expected) => {
  expect(formatText({ kind: "number", value }, pattern, host)).toEqual({ kind: "string", value: expected });
});

it("places Unicode minus before elapsed literals", () => {
  expect(formatText({ kind: "number", value: -1 }, '"Time "[h]', { ...host, unicodeMinus: true }))
    .toEqual({ kind: "string", value: '−Time 24' });
});
