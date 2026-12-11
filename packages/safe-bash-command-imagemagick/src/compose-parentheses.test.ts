import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const grouped = ["(", "-compose", "Multiply", "xc:red", ")", "(", "-compose", "Screen", "xc:blue", ")"];

// Observed with ImageMagick 7.1.2-35 Q16-HDRI.

it.each([
  { name: "last setting across groups", args: grouped, expected: "Screen;Screen;" },
  { name: "scoped settings", args: ["-respect-parentheses", ...grouped], expected: "Multiply;Screen;" },
  { name: "ungrouped settings", args: ["-compose", "Multiply", "xc:red", "-compose", "Screen", "xc:blue"], expected: "Screen;Screen;" },
  { name: "nested groups", args: ["(", ...grouped, ")"], expected: "Screen;Screen;" },
  { name: "deleted final image", args: [...grouped, "-delete", "1"], expected: "Screen;" },
  { name: "explicit outer setting", args: ["-respect-parentheses", "-compose", "Over", ...grouped], expected: "Over;Over;" },
])(`sync: $name`, async ({ args, expected }) => {

  const files = new Map<string, Uint8Array>();
  const argv = [...args, "-format", "%[compose];", "info:/out"];

  const result = runMagickCliSync(argv, files);
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe("");
  const bytes = files.get("/out")!;
  expect(new TextDecoder().decode(bytes)).toBe(expected);
});
