import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI raw RGBA reference bytes.

for (const depth of [8, 16])
for (const unequal of [false, true])
it.each([
    { colors: ["#014589", "#490321"], rgba16: "000500000000ffff", rgba8: "000000ff" },
    { colors: ["#014589", "#490321", "#965403"], rgba16: "198affffffffffff", rgba8: "19ffffff" },
    { colors: ["#014589"], rgba16: "010145458989ffff", rgba8: "014589ff" },
])(`sync: retains InverseLog precision at depth ${depth}, unequal sizes ${unequal}, $colors`, async ({ colors, rgba16, rgba8 }) => {
    const inputs = colors.flatMap((color, index) => ["-size", unequal && index > 0 ? "2x1" : "1x1", `xc:${color}`]);
    const argv = [...inputs, "-evaluate-sequence", "InverseLog", "-depth", String(depth), "-endian", "MSB", "rgba:-"];

    const files = new Map<string, Uint8Array>();
    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = Buffer.from("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : []);
    expect(output.toString("hex")).toBe((depth === 16 ? rgba16 : rgba8).repeat(unequal && colors.length > 1 ? 2 : 1));
});
