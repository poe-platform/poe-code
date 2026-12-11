import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

for (const type of ["Grayscale", "Bilevel"] as const) {
  const grouped = ["xc:red", "(", "xc:blue", "-type", type, ")"];
  const blue = type === "Grayscale" ? [18, 18, 18, 255] : [0, 0, 0, 255];

for (const output of ["info", "rgba"] as const)
  it.each([
    { name: "unscoped setting", args: grouped, types: [type, type] },
    { name: "scoped setting", args: ["-respect-parentheses", ...grouped], types: ["Palette", type] },
    { name: "nested groups", args: ["xc:red", "(", "(", "xc:blue", "-type", type, ")", ")"], types: [type, type] },
    { name: "deleted later frame", args: [...grouped, "-delete", "1"], types: [type] },
    { name: "scoped deleted frame", args: ["-respect-parentheses", ...grouped, "-delete", "1"], types: ["Palette"] },
    { name: "restored outer type", args: ["-respect-parentheses", "-type", "TrueColor", ...grouped], types: ["Palette", type] },
  ])(`sync ${output} ${type}: $name`, async ({ args, types }) => {

    const files = new Map<string, Uint8Array>();
    const argv = [...args, ...(output === "info"
      ? ["-format", "%[type];", "info:/out"] : ["-depth", "8", "rgba:/out"])];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe("");
    const bytes = files.get("/out")!;
    if (output === "info") expect(new TextDecoder().decode(bytes)).toBe(`${types.join(";")};`);
    else expect([...bytes]).toEqual([255, 0, 0, 255, ...(types.length === 2 ? blue : [])]);
  });

}
