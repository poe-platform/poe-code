import { expect, it } from "vitest";
import { inferText } from "./inference.js";

it("enters an exact legacy error constant as an error", () => {
  expect(inferText("#N/A", { sheets: [] })).toEqual({ value: { kind: "error", value: "#N/A" } });
});

it.each(["#N/A", "#DIV/0!"])("preserves explicit text entry for %s", text => {
  const expected = { value: { kind: "string", value: text } };
  expect(inferText("'" + text, { sheets: [] })).toEqual(expected);
  expect(inferText(text, { sheets: [] }, "@")).toEqual(expected);
});

it.each(["#n/a", " #N/A", "#N/A ", "#N/Aextra", "#SPILL!", "#CALC!"])(
  "keeps existing literal behavior outside the measured legacy spellings: %s", text => {
    expect(inferText(text, { sheets: [] })).toEqual({ value: { kind: "string", value: text } });
  });

it.each([
  ["5", { kind: "number", value: 5 }],
  ["TRUE", { kind: "boolean", value: true }],
  ["FALSE", { kind: "boolean", value: false }],
  ["", { kind: "blank" }]
] as const)("preserves ordinary entry: %s", (text, value) => {
  expect(inferText(text, { sheets: [] })).toEqual({ value });
});
