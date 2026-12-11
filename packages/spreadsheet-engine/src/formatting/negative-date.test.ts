import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "../engine.js";
import { formatText, type FormatHost } from "./number-format.js";

const host: FormatHost = {
  book: {}, tick() {}, context: {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  }
};

// Excel caches in IronCalc cbb40012, calc_tests/TEXT/TEXT.xlsx, DATES!B26:F26.
it.each([
  "yyyy-mm-dd", "m/d/y", "dd/mm--yy", "ddd--/--mmm--/++yyy",
  "dddd/mmmm/yyyyy", "ddddd/mmmmm/yyyyy"
])("rejects negative 1900 date serials with %s", pattern => {
  for (const value of [-1, -0.5, -Number.EPSILON]) {
    for (const book of [{}, { dateSystem: "1900" }] as const) {
      expect(formatText({ kind: "number", value }, pattern, { ...host, book }))
        .toEqual({ kind: "error", value: "#VALUE!" });
    }
  }
});

it.each([
  [-1, "0.00", "-1.00"],
  [-1, '0.00;[Red](0.00)', "(1.00)"],
  [-1, '0.00" days"', "-1.00 days"],
  [-1, "[h]:mm:ss", "-24:00:00"],
  [45292, "yyyy-mm-dd", "2024-01-01"],
  [1, "yyyy-mm-dd", "1900-01-01"]
] as const)("preserves TEXT(%s, %s)", (value, pattern, expected) => {
  expect(formatText({ kind: "number", value }, pattern, host)).toEqual({ kind: "string", value: expected });
});

it("preserves negative serials in the 1904 date system", () => {
  expect(formatText({ kind: "number", value: -1 }, "yyyy-mm-dd", { ...host, book: { dateSystem: "1904" } }))
    .toEqual({ kind: "string", value: "1903-12-31" });
});
