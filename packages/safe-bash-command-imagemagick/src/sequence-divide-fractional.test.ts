import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Raw RGBA references from ImageMagick 7.1.2-35 Q16-HDRI.

for (const grouped of [false, true])
it.each([
    { tail: ["-depth", "16", "-endian", "MSB"], expected: "0001000100010003" },
    { tail: ["-evaluate", "Multiply", "30000", "-depth", "8"], expected: "4c5344ff" },
    { tail: ["-depth", "8"], expected: "00000000" },
])(`sync: retains Divide fractions for $tail (grouped=${grouped})`, async ({ tail, expected }) => {

    const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

    const inputs = ["xc:#ef7f4359", "xc:#9c5a27e1"];
    const args = [...inputs.flatMap(input => grouped ? ["(", input, ")"] : [input]),
        "-evaluate-sequence", "Divide", ...tail, "rgba:/out"];
    const result = runMagickCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0 });
    const output = files.get("/out")!;
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
