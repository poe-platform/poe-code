import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const grouped = ["(", "-interlace", "plane", "xc:red", ")", "(", "-interlace", "line", "xc:blue", ")"];

it.each([
  { name: "last setting across groups", args: grouped, expected: "Line;Line;" },
  { name: "scoped settings", args: ["-respect-parentheses", ...grouped], expected: "Plane;Line;" },
  { name: "ungrouped settings", args: ["-interlace", "plane", "xc:red", "-interlace", "line", "xc:blue"], expected: "Line;Line;" },
  { name: "nested groups", args: ["(", ...grouped, ")"], expected: "Line;Line;" },
  { name: "deleted last frame", args: [...grouped, "-delete", "1"], expected: "Line;" },
  { name: "scoped deleted frame", args: ["-respect-parentheses", ...grouped, "-delete", "1"], expected: "Plane;" },
])(`sync: $name`, async ({ args, expected }) => {

  const files = new Map<string, Uint8Array>();
  const argv = [...args, "-format", "%[interlace];", "info:-"];

  const result = runMagickCliSync(argv, files);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).toBe(expected);
});
