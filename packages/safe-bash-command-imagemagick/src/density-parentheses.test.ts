import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const density = ["(", "-density", "100", "xc:red", ")", "(", "-density", "200", "xc:blue", ")"];
const units = ["(", "-units", "PixelsPerInch", "xc:red", ")", "(", "-units", "PixelsPerCentimeter", "xc:blue", ")"];

it.each([
  { name: "group density", args: density, format: "%x,%y,%U;", expected: "200,200,Undefined;200,200,Undefined;" },
  { name: "reversed density", args: [...density, "-reverse"], format: "%x,%y,%U;", expected: "200,200,Undefined;200,200,Undefined;" },
  { name: "group units", args: units, format: "%U;", expected: "PixelsPerCentimeter;PixelsPerCentimeter;" },
  { name: "scoped density", args: ["-respect-parentheses", ...density], format: "%x,%y,%U;", expected: "100,100,Undefined;200,200,Undefined;" },
  { name: "ungrouped density", args: ["-density", "100", "xc:red", "-density", "200", "xc:blue"], format: "%x,%y,%U;", expected: "200,200,Undefined;200,200,Undefined;" },
  { name: "scoped units", args: ["-respect-parentheses", ...units], format: "%U;", expected: "PixelsPerInch;PixelsPerCentimeter;" },
])(`sync: $name`, async ({ args, format, expected }) => {

  const files = new Map<string, Uint8Array>();
  const argv = [...args, "-format", format, "info:-"];

  const result = runMagickCliSync(argv, files);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).toBe(expected);
});
