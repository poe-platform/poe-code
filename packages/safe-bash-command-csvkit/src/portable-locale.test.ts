import { test, expect, vi } from "vitest";
import { portableLocale } from "./portable-locale.js";
import { CsvkitDiagnostic } from "./errors.js";
import { defaultLimits } from "./engine.js";

test("portable C formatting rounds binary floats half-even and keeps fixed notation", () => {
  expect(portableLocale.formatNumber("0.0625", "C", "%.3f", true)).toBe("0.062");
  expect(portableLocale.formatNumber("2.675", "C", "%.2f", true)).toBe("2.67");
  expect(portableLocale.formatNumber("1000000000000000000000", "C", "%.3f", true)).toBe("1000000000000000000000.000");
  expect(portableLocale.formatNumber("-0", "C", "%.3f", true)).toBe("-0.000");
});

test.each([
  ["1234567.1255", true, "1,234,567.126"],
  ["1234567.1245", true, "1,234,567.124"],
  ["1234567.1000", false, "1234567.1"],
  ["999.9999", true, "1,000"],
  ["-1230", true, "-1,230"],
  ["9007199254740993", true, "9,007,199,254,740,993"],
  ["-0.0001", true, "-0"],
  ["1e-100", true, "0"],
] as const)("portable decimal pattern formats %s (grouping %s)", (value, grouping, expected) => {
  expect(portableLocale.formatNumber(value, "C", "#,##0.###", grouping)).toBe(expected);
});

test.each(["C", "C.UTF-8", "C.utf8", "POSIX"])("portable printf formats omit C-locale grouping in %s", locale => {
  expect(portableLocale.formatNumber("1234.5", locale, "%.3f", true)).toBe("1234.500");
  expect(portableLocale.formatNumber("-1234.5", locale, "%.3f", true)).toBe("-1234.500");
  expect(portableLocale.formatNumber("1234.5", locale, "%.3f", false)).toBe("1234.500");
  expect(portableLocale.formatNumber("-1234.5", locale, "%d", true)).toBe("-1234");
  expect(portableLocale.formatNumber("1234.500", locale, "%s", true)).toBe("1234.500");
});

test("portable printf formats retain explicit non-C grouping", () => {
  expect(portableLocale.formatNumber("1234.5", "en_US", "%.3f", true)).toBe("1,234.500");
  expect(portableLocale.formatNumber("1234.5", "en_US", "%.3f", false)).toBe("1234.500");
  expect(portableLocale.formatNumber("-1234.5", "en_US", "%d", true)).toBe("-1,234");
  expect(portableLocale.formatNumber("-1234.5", "en_US", "%d", false)).toBe("-1234");
});

// Decimal inputs from recorded csvkit 2.2.0 cases, plus sign/exponent boundaries.
// The locale returns raw integer text before csvstat's trailing-zero handling.
test.each([
  ["9007199254740993", "9007199254740993"],
  ["-9007199254740993.9", "-9007199254740993"],
  ["12.9999999999999999", "12"],
  ["0.5", "0"],
  ["10", "10"],
  ["123.000", "123"],
  ["2.5e10", "25000000000"],
  ["2.5e-10", "0"],
  ["0.0625", "0"],
  ["1e23", "100000000000000000000000"],
  ["-12.9999999999999999", "-12"],
  ["-0.9999999999999999", "0"],
  ["-0", "0"],
  ["1e309", "1" + "0".repeat(309)],
])("portable integer formatting truncates exact Decimal %s", (value, expected) => {
  expect(portableLocale.formatNumber(value, "C", "%d", true)).toBe(expected);
});

test("integer conversion aliases preserve precision and locale grouping", () => {
  expect(portableLocale.formatNumber("-9007199254740993.9", "en_US", "%i", true)).toBe("-9,007,199,254,740,993");
  expect(portableLocale.formatNumber("12.9999999999999999", "C", "%i", true)).toBe("12");
});

test.each(["Infinity", "-Infinity", "NaN", "sNaN"])("integer formatting rejects %s", value => {
  expect(() => portableLocale.formatNumber(value, "C", "%d", false)).toThrow("non-finite integer formatting");
});

test.each([
  [{ maxDecimalDigits: 8 }, "Decimal formatting budget exceeded"],
  [{ maxDecimalExponent: 8 }, "Decimal formatting budget exceeded"],
  [{ maxOutputBytes: 8 }, "output byte budget exceeded"],
  [{ maxWork: 100 }, "work budget exceeded"],
  [{ maxRetainedBytes: 100 }, "retained byte budget exceeded"],
])("integer formatting admits expansion under limits %j", (limits, diagnostic) => {
  let work = 0, retained = 0;
  const budget = {
    limits: { ...defaultLimits, ...limits },
    step(units = 1) { work += units; if (work > budget.limits.maxWork) throw new Error("work budget exceeded"); },
    retain(bytes: number) { retained += bytes; if (retained > budget.limits.maxRetainedBytes) throw new Error("retained byte budget exceeded"); }
  };
  const repeat = vi.spyOn(String.prototype, "repeat");
  try {
    expect(() => portableLocale.formatNumber("1e1000000", "C", "%d", false, budget)).toThrow(diagnostic);
    expect(repeat).not.toHaveBeenCalled();
  } finally { repeat.mockRestore(); }
});

test("integer formatting admits the sign and grouping before expansion", () => {
  const budget = { limits: { ...defaultLimits, maxOutputBytes: 21 }, step() {}, retain() {} };
  expect(() => portableLocale.formatNumber("-9007199254740993.9", "en_US", "%i", true, budget)).toThrow("output byte budget exceeded");
  expect(portableLocale.formatNumber("-9007199254740993.9", "en_US", "%i", true, {
    ...budget, limits: { ...budget.limits, maxOutputBytes: 22 }
  })).toBe("-9,007,199,254,740,993");
});

test.each(["%,.3f", "%,.2e", "%,d"])("portable printf rejects the comma flag in %s", format => {
  for (const grouping of [true, false]) {
    expect(() => portableLocale.formatNumber("1234.5", "C", format, grouping))
      .toThrow(new CsvkitDiagnostic("TypeError: not enough arguments for format string"));
  }
});
