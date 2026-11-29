import { expect, it } from "vitest";
import { inferText } from "./inference.js";

it.each([
  ["$1,234.50", 1234.5, "$#,##0.00_);[Red]($#,##0.00)"],
  ["$.50", 0.5, "$#,##0.00_);[Red]($#,##0.00)"],
  ["$-1.25", -1.25, "$#,##0.00_);[Red]($#,##0.00)"],
  ["$5.00", 5, "$#,##0_);[Red]($#,##0)"],
  ["$0.00", 0, "$#,##0_);[Red]($#,##0)"],
  ["$-5", -5, "$#,##0_);[Red]($#,##0)"]
])("retains the numeric value and currency precision of %s", (text, value, format) => {
  expect(inferText(text, { sheets: [] })).toEqual({ value: { kind: "number", value }, format });
});

it("keeps explicitly quoted or text-formatted currency as text", () => {
  const text = "$1,234.50", expected = { value: { kind: "string", value: text } };
  expect(inferText("'" + text, { sheets: [] })).toEqual(expected);
  expect(inferText(text, { sheets: [] }, "@")).toEqual(expected);
});
