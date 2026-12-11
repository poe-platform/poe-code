import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const groups = ["(", "-quality", "30", "xc:red", ")", "(", "-quality", "70", "xc:blue", ")"];

it.each([
  { name: "scoped quality", args: ["-respect-parentheses", ...groups], expected: "30;70;" },
  { name: "unscoped quality", args: groups, expected: "70;70;" },
  { name: "ungrouped quality", args: ["-quality", "30", "xc:red", "-quality", "70", "xc:blue"], expected: "70;70;" },
  { name: "reversed scoped quality", args: ["-respect-parentheses", ...groups, "-reverse"], expected: "70;30;" },
  { name: "outer quality override", args: ["-respect-parentheses", ...groups, "-quality", "80"], expected: "80;80;" },
])(`sync: $name`, async ({ args, expected }) => {

  const files = new Map<string, Uint8Array>();
  const argv = [...args, "-format", "%Q;", "info:-"];

  const result = runMagickCliSync(argv, files);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).toBe(expected);
});
