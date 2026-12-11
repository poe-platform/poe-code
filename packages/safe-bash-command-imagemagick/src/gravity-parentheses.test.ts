import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI formats gravity from the active scoped option.

it.each([
  { name: "outer gravity", args: ["-gravity", "South", "-respect-parentheses", "(", "-gravity", "East", "xc:red", ")"], expected: "South|South;" },
  { name: "unset outer gravity", args: ["-respect-parentheses", "(", "-gravity", "East", "xc:red", ")"], expected: "|;" },
  { name: "unscoped group", args: ["(", "-gravity", "East", "xc:red", ")"], expected: "East|East;" },
  { name: "disabled scoping", args: ["-gravity", "South", "-respect-parentheses", "+respect-parentheses", "(", "-gravity", "East", "xc:red", ")"], expected: "East|East;" },
  { name: "outer image", args: ["-gravity", "South", "xc:white", "-respect-parentheses", "(", "-gravity", "East", "xc:red", ")"], expected: "South|South;South|South;" },
  { name: "inner output", args: ["-gravity", "South", "-respect-parentheses", "(", "-gravity", "East", "xc:red", "-write", "info:", ")"], expected: "East|East;South|South;" },
  { name: "nested restoration", args: ["-gravity", "South", "-respect-parentheses", "(", "-gravity", "East", "(", "-gravity", "North", "xc:red", ")", "-write", "info:", ")"], expected: "East|East;South|South;" },
  { name: "output after restoration", args: ["-gravity", "South", "-respect-parentheses", "(", "-gravity", "East", "xc:red", ")", "-write", "info:"], expected: "South|South;South|South;" },
])(`sync: $name`, async ({ args, expected }) => {

  const files = new Map<string, Uint8Array>();
  const argv = ["-format", "%[gravity]|%[option:gravity];", ...args, "info:"];

  const result = runMagickCliSync(argv, files);
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toBe(expected);
  expect(result.stderr).toBe(expected === "|;"
    ? "magick: unknown image property '%[gravity]'\nmagick: unknown image property '%[option:gravity]'\n" : "");
});
