import { expect, it } from "vitest";
import { parseArgumentJson } from "./json-input.js";

it.each([
  "9007199254740993", "9007199254740993.0", "9.007199254740993e15",
  "90071992547409930e-1", "-9007199254740993.0", "1e-999", "-1e-999",
  "1.0000000000000001", "0.1234567890123456789", "1e999"
])("rejects numeric loss in nested JSON: %s", token => {
  expect(() => parseArgumentJson(`{"values":[${token}]}`)).toThrow();
});

it.each([
  ["9007199254740992.0", 9007199254740992],
  ["9.007199254740992E+15", 9007199254740992],
  ["90071992547409920e-1", 9007199254740992],
  ["1000000000000000128.0", 1000000000000000128],
  ["-5.20", -5.2], ["0.1", 0.1], ["1.2500e-2", 0.0125],
  ["5e-324", Number.MIN_VALUE], ["0e999", 0], ["-0.0e-999", -0]
])("preserves a representable decimal value: %s", (token, value) => {
  expect(parseArgumentJson(`{"value":${token}}`)).toEqual({ value });
});

it("leaves numeric text inside escaped strings unchanged", () => {
  const value = { value: '"9007199254740993.0" \\ 1e-999' };
  expect(parseArgumentJson(JSON.stringify(value))).toEqual(value);
});
