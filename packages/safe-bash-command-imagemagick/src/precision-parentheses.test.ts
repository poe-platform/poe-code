import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

  it.each([
    { name: "changed precision with scoped settings", args: ["-respect-parentheses", "(", "xc:blue", "-precision", "9", ")", "-delete", "1"], expected: "0.333333333" },
    { name: "changed precision without scoped settings", args: ["(", "xc:blue", "-precision", "9", ")", "-delete", "1"], expected: "0.333333333" },
    { name: "unchanged precision with scoped settings", args: ["-respect-parentheses", "(", "xc:blue", ")", "-delete", "1"], expected: "0.33" },
    { name: "child image uses the same precision", args: ["-respect-parentheses", "(", "xc:blue", "-precision", "9", ")", "-delete", "0"], expected: "0.333333333" },
    { name: "nested precision survives both groups", args: ["-respect-parentheses", "(", "-precision", "4", "(", "xc:blue", "-precision", "9", ")", ")", "-delete", "1"], expected: "0.333333333" },
    { name: "later precision overrides grouped precision", args: ["-respect-parentheses", "(", "xc:blue", "-precision", "9", ")", "-delete", "1", "-precision", "3"], expected: "0.333" },
    { name: "format still restores after the group", args: ["-respect-parentheses", "(", "xc:blue", "-precision", "9", "-format", "%w", ")", "-delete", "1"], expected: "0.333333333" },
    { name: "size still restores after the group", args: ["-size", "3x1", "-respect-parentheses", "(", "-size", "2x1", "xc:blue", "-precision", "9", ")", "-delete", "0,1", "xc:red", "-format", "%w|%[fx:1/3]"], expected: "3|0.333333333" }
  ])(`sync: $name`, async ({ args, expected }) => {

    const argv = ["xc:red", "-precision", "2", "-format", "%[fx:1/3]", ...args, "info:"];

    const result = runMagickCliSync(argv, new Map());
    expect({ ...result, stdout: result.stdout, stderr: result.stderr })
      .toEqual({ exitCode: 0, stdout: expected, stderr: "" });
  });
