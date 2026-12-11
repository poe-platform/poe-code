import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

  it.each([
    { args: ["xc:red", "-set", "digits", "4", "-precision", "%[digits]"], expected: "0.3333|0.1111" },
    { args: ["xc:red", "-define", "pr=3", "-precision", "%[option:pr]"], expected: "0.333|0.111" },
    { args: ["xc:red", "-precision", "%[fx:w+2]"], expected: "0.333|0.111" },
    { args: ["-define", "pr=3", "-precision", "%[option:pr]", "xc:red"], expected: "0.333|0.111" },
    { args: ["xc:red", "xc:blue", "-precision", "%[fx:n+1]"], expected: "0.333|0.1110.333|0.111" },
    { args: ["xc:red", "-set", "digits", "0", "-precision", "%[digits]"], expected: "0.333333|0.111111" },
    { args: ["xc:red", "-precision", "3"], expected: "0.333|0.111" },
    { args: ["xc:red", "-set", "digits", "invalid", "-precision", "%[digits]"], expected: "", exitCode: 1 },
    { args: ["xc:red", "-define", "pr=invalid", "-precision", "%[option:pr]"], expected: "", exitCode: 1 }
  ])(`expands precision before validation (sync): $args`, async ({ args, expected, exitCode = 0 }) => {

    const argv = [...args, "-format", "%[fx:1/3]|%[fx:1/9]", "info:-"];

    const result = runMagickCliSync(argv, new Map());
    expect({ ...result, stdout: result.stdout, stderr: result.stderr })
      .toEqual({ exitCode, stdout: expected, stderr: exitCode ? "magick: invalid argument for option '-precision': invalid\n" : "" });
  });
