import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

it.each([
  { name: "image property", args: ["-set", "interlace", "Line"], expected: "Line;" },
  { name: "CLI setting", args: ["-interlace", "Line"], expected: "Line;" },
  { name: "default", args: [], expected: "None;" },
  { name: "case-insensitive key and literal value", args: ["-set", "INTERLACE", "lInE"], expected: "lInE;" },
  { name: "arbitrary text", args: ["-set", "interlace", "custom"], expected: "custom;" },
  { name: "empty text", args: ["-set", "interlace", ""], expected: ";" },
  { name: "removed property", args: ["-set", "interlace", "Line", "+set", "interlace"], expected: "None;" },
  { name: "earlier CLI setting", args: ["-interlace", "Plane", "-set", "interlace", "Line"], expected: "Line;" },
  { name: "later CLI setting", args: ["-set", "interlace", "Line", "-interlace", "Plane"], expected: "Line;" },
  { name: "removed property exposes CLI setting", args: ["-interlace", "Plane", "-set", "interlace", "Line", "+set", "interlace"], expected: "Plane;" },
  { name: "per-image property", args: ["-set", "interlace", "Line", "xc:blue"], expected: "Line;None;" },
  { name: "property expansion", args: ["-set", "label", "Line", "-set", "interlace", "%[label]"], expected: "Line;" },
])(`sync: reports interlace from $name`, async ({ args, expected }) => {

  const files = new Map<string, Uint8Array>();
  const argv = ["xc:red", ...args, "-format", "%[interlace];", "info:-"];

  const result = runMagickCliSync(argv, files);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).toBe(expected);
});
