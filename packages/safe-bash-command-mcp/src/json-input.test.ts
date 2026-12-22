import { expect, it, vi } from "vitest";
import { parseArgumentJson } from "./json-input.js";

it.each([
  "9007199254740993", "9007199254740993.0", "9.007199254740993e15",
  "90071992547409930e-1", "-9007199254740993.0", "1e-999", "-1e-999",
  "1.0000000000000001", "0.1234567890123456789", "1e999",
  "-9007199254740993", "9999999999999999", "-9999999999999999",
  "999999999999999.01", "-999999999999999.01", "1.0000000000000001e1"
])("rejects numeric loss in nested JSON: %s", token => {
  expect(() => parseArgumentJson(`{"values":[${token}]}`)).toThrow();
});

it.each([
  ["0", 0], ["-0", -0],
  ["999999999999999", 999999999999999], ["-999999999999999", -999999999999999],
  ["1000000000000000", 1000000000000000], ["-1000000000000000", -1000000000000000],
  ["9007199254740992", 9007199254740992], ["-9007199254740992", -9007199254740992],
  ["9007199254740992.0", 9007199254740992],
  ["9.007199254740992E+15", 9007199254740992],
  ["90071992547409920e-1", 9007199254740992],
  ["1000000000000000128.0", 1000000000000000128],
  ["-5.20", -5.2], ["0.1", 0.1], ["1.2500e-2", 0.0125],
  ["5e-324", Number.MIN_VALUE], ["0e999", 0], ["-0.0e-999", -0]
])("preserves a representable decimal value: %s", (token, value) => {
  expect(parseArgumentJson(`{"value":${token}}`)).toEqual({ value });
});

it("parses short signed integers without allocating BigInts", () => {
  const bigint = vi.spyOn(globalThis, "BigInt");
  try {
    expect(parseArgumentJson('[0,-0,1,-1,999999999999999,-999999999999999]'))
      .toEqual([0, -0, 1, -1, 999999999999999, -999999999999999]);
    expect(bigint).not.toHaveBeenCalled();
  } finally {
    bigint.mockRestore();
  }
});

it("keeps checking the budget while scanning short integers", () => {
  const checkBudget = vi.fn(() => {
    if (checkBudget.mock.calls.length === 4) throw new Error("budget exhausted");
  });
  expect(() => parseArgumentJson(`[${"123456789012345,".repeat(1000)}0]`, checkBudget))
    .toThrow("budget exhausted");
});

it("leaves numeric text inside escaped strings unchanged", () => {
  const value = { value: '"9007199254740993.0" \\ 1e-999' };
  expect(parseArgumentJson(JSON.stringify(value))).toEqual(value);
  expect(parseArgumentJson(String.raw`{"value":"\"9007199254740993\" \\ \u0031e999","number":-999999999999999}`))
    .toEqual({ value: '"9007199254740993" \\ 1e999', number: -999999999999999 });
  expect(() => parseArgumentJson(String.raw`{"value":"\"1\" \\","number":9007199254740993}`))
    .toThrow("loses precision");
});
