import { expect, it } from "vitest";
import { inferText } from "./inference.js";

it.each([
  ["−2", -2], ["−12.5", -12.5], ["−.5", -0.5], ["−1.25e+3", -1250],
  ["−1.25E-3", -0.00125], ["−0", -0], ["−0.0e+3", -0], ["  −2  ", -2],
  ["−1,250.5", -1250.5], ["-2", -2], ["+2", 2], ["-0", -0], ["0", 0]
])("infers the numeric sign in %s", (text, value) => {
  expect(inferText(text, { sheets: [] }).value).toEqual({ kind: "number", value });
});

it.each(["−", "a−2", "−−2", "−-2", "−+2", "-−2", "+−2", "− 2", "−2e", "−2x", "−1,25"])(
  "preserves nonnumeric text %s", text => {
    expect(inferText(text, { sheets: [] }).value).toEqual({ kind: "string", value: text });
  }
);

it.each(["−2", "−12.5", "−1.25e3", "−0"])("preserves explicit text %s", text => {
  const expected = { value: { kind: "string", value: text } };
  expect(inferText("'" + text, { sheets: [] })).toEqual(expected);
  expect(inferText(text, { sheets: [] }, "@")).toEqual(expected);
});
