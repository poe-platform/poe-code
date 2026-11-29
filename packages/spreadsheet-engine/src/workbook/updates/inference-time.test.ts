import { expect, it } from "vitest";
import { inferText } from "./inference.js";

it.each([
  ["1:45 PM", 49500], ["1:45:30 PM", 49530], ["1 PM", 46800],
  ["12:00 AM", 0], ["12 AM", 0], ["12:00 PM", 43200], ["12 PM", 43200],
  ["1:45 AM", 6300], ["11:59:59 PM", 86399], [" 1:45 pm ", 49500],
  ["1:45PM", 49500], ["1:45:30.5 PM", 49530.5]
])("infers %s as a 12-hour time", (text, seconds) => {
  expect(inferText(text, { sheets: [] })).toEqual({
    value: { kind: "number", value: seconds / 86400 }, format: "h:mm:ss AM/PM"
  });
});

it.each([
  "13:45 PM", "1:60 PM", "1:45:60 PM", "1::30 PM", "1: PM", "PM", "AM",
  "1.5 PM", "1:2.5 PM", "1:45:. PM", "1:45:3.4.5 PM", "1:45:30:00 PM", "1 PM extra"
])("keeps invalid time %s as text", text => {
  expect(inferText(text, { sheets: [] })).toEqual({ value: { kind: "string", value: text } });
});

it("preserves explicitly entered text times", () => {
  expect(inferText("'1:45 PM", { sheets: [] })).toEqual({ value: { kind: "string", value: "1:45 PM" } });
  expect(inferText("1:45 PM", { sheets: [] }, "@")).toEqual({ value: { kind: "string", value: "1:45 PM" } });
});
