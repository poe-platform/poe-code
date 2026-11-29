import { expect, it } from "vitest";
import { inferText } from "./inference.js";

it.each([
  ["2024-02-29 13:45:00", "yyyy-mmm-dd h:mm:ss"],
  ['2024-02-29T13:45:00Z', 'yyyy-mm-dd"T"hh:mm:ss"Z"'],
  ["02/29/2024 1:45 PM", "m/d/yyyy h:mm:ss AM/PM"]
])("infers %s with its date-time format in both date systems", (text, format) => {
  for (const dateSystem of ["1900", "1904"] as const) {
    const result = inferText(text, { sheets: [], dateSystem });
    expect(result.format).toBe(format);
    expect(result.value.kind).toBe("number");
    expect(result.value).toEqual({ kind: "number", value: (dateSystem === "1900" ? 45351 : 43889) + 13.75 / 24 });
  }
});

it.each([
  ["02/29/2024 12:00 AM", 0],
  ["02/29/2024 12:00 PM", 0.5],
  ["2024-02-29 00:00:00", 0],
  ["2024-02-29 23:59:59.5", 86399.5 / 86400]
])("preserves the time of day in %s", (text, fraction) => {
  expect(inferText(text, { sheets: [] }).value).toEqual({ kind: "number", value: 45351 + fraction });
});

it.each([
  "2023-02-29 13:45:00", "2024-02-30 13:45:00", "2024-02-29 24:00:00",
  "2024-02-29 13:60:00", "2024-02-29 13:45:60", "2024-02-29 13::00",
  "2024-02-29 1.5:45:00", "2024-02-29 13:45:00junk", "2024-02-29T13:45:00Zjunk",
  "02/29/2024 13:45 PM", "02/29/2024 0:45 AM", "2024-02-29 13:45:00 01:00:00"
])("keeps invalid date-times as text: %s", text => {
  expect(inferText(text, { sheets: [] })).toEqual({ value: { kind: "string", value: text } });
});

it("honors explicit text and preserves date-only formats", () => {
  const text = "2024-02-29 13:45:00";
  expect(inferText("'" + text, { sheets: [] })).toEqual({ value: { kind: "string", value: text } });
  expect(inferText(text, { sheets: [] }, "@")).toEqual({ value: { kind: "string", value: text } });
  expect(inferText("2024-02-29", { sheets: [] })).toEqual({ value: { kind: "number", value: 45351 }, format: "yyyy-mm-dd" });
});
