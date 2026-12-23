import { expect, test, vi } from "vitest";
import { defaultLimits } from "./engine.js";
import { portableLocale } from "./portable-locale.js";

// Recorded csvkit 2.2.0 / CPython 3.14.0 format_decimal, LC_ALL=C.
test.each([
  ["9007199254740993", "9007199254740992.00"],
  ["-9007199254740993.9", "-9007199254740994.00"],
  ["12.9999999999999999", "00013.00"],
  ["0.5", "00000.50"],
  ["10", "00010.00"],
  ["123.000", "00123.00"],
  ["2.5e10", "25000000000.00"],
  ["2.5e-10", "00000.00"],
  ["0.0625", "00000.06"],
  ["1e23", "99999999999999991611392.00"],
])("portable zero-filled width formats %s", (value, expected) => {
  expect(portableLocale.formatNumber(value, "C", "%08.2f", true)).toBe(expected);
});

test("zero-filled width includes the sign and never truncates the result", () => {
  expect(portableLocale.formatNumber("-0.5", "C", "%08.2f", true)).toBe("-0000.50");
  expect(portableLocale.formatNumber("-0", "C", "%08.2f", true)).toBe("-0000.00");
  expect(portableLocale.formatNumber("99999.999", "C", "%08.2f", true)).toBe("100000.00");
  expect(portableLocale.formatNumber("0.5", "C", "%.2f", true)).toBe("0.50");
  expect(portableLocale.formatNumber("-0.5", "C", "%02.2f", true)).toBe("-0.50");
  expect(portableLocale.formatNumber("0.5", "C", "%08.0f", true)).toBe("00000000");
});

test.each(["%0x8.2f", "%08f", "%08..2f", "%09007199254740992.2f"])("zero-filled width rejects invalid %s", format => {
  expect(() => portableLocale.formatNumber("0.5", "C", format, true)).toThrow("unsupported or unqualified");
});

test.each([
  ["Infinity", "00000inf"],
  ["-Infinity", "-0000inf"],
  ["NaN", "00000nan"],
])("zero-filled width pads %s under the same admission limits", (value, expected) => {
  expect(portableLocale.formatNumber(value, "C", "%08.2f", true)).toBe(expected);
  const budget = { limits: { ...defaultLimits, maxOutputBytes: 7 }, step() {}, retain() {} };
  expect(() => portableLocale.formatNumber(value, "C", "%08.2f", true, budget)).toThrow("output byte budget exceeded");
});

test.each([
  ["%01000.2f", { maxDecimalDigits: 8 }, "Decimal formatting budget exceeded"],
  ["%08.1000f", { maxDecimalExponent: 8 }, "Decimal formatting budget exceeded"],
  ["%01000.2f", { maxOutputBytes: 8 }, "output byte budget exceeded"],
  ["%01000.2f", { maxWork: 100 }, "work budget exceeded"],
  ["%01000.2f", { maxRetainedBytes: 100 }, "retained byte budget exceeded"],
] as const)("zero-filled %s admits expansion under limits %j", (format, limits, diagnostic) => {
  let work = 0, retained = 0;
  const budget = {
    limits: { ...defaultLimits, ...limits },
    step(units = 1) { work += units; if (work > budget.limits.maxWork) throw new Error("work budget exceeded"); },
    retain(bytes: number) { retained += bytes; if (retained > budget.limits.maxRetainedBytes) throw new Error("retained byte budget exceeded"); }
  };
  const padStart = vi.spyOn(String.prototype, "padStart");
  const repeat = vi.spyOn(String.prototype, "repeat");
  try {
    expect(() => portableLocale.formatNumber("0.5", "C", format, true, budget)).toThrow(diagnostic);
    expect(padStart).not.toHaveBeenCalled();
    expect(repeat).not.toHaveBeenCalled();
  } finally { padStart.mockRestore(); repeat.mockRestore(); }
});

test("zero-filled width admits only unavoidable output before csvstat strips zeroes", () => {
  const budget = { limits: { ...defaultLimits, maxOutputBytes: 6 }, step() {}, retain() {} };
  expect(portableLocale.formatNumber("10", "C", "%08.2f", true, budget)).toBe("00010.00");
});
