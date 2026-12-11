import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: 8-bit input gains working precision before reduction.

it.each([
    { operation: "ThresholdBlack", edit: ["Add", "3%"], expected: "11b81bc225cc6208761c8a30" },
    { operation: "Max", edit: ["Add", "3%"], expected: "11b81bc225cc6208761c8a30" },
    { operation: "ThresholdWhite", edit: ["Multiply", "0.47"], expected: "04b809700e282a7733e73d57" },
    { operation: "Min", edit: ["Multiply", "0.47"], expected: "04b809700e282a7733e73d57" },
])(`sync: $operation retains selected working samples after $edit`, async ({ operation, edit, expected }) => {
    const input = new Uint8Array([...new TextEncoder().encode("P6\n2 1\n255\n"), 10, 20, 30, 90, 110, 130]);
    const files = new Map([["/in.ppm", input]]);

    const args = ["/in.ppm", "(", "+clone", "-evaluate", ...edit, ")", "-evaluate-sequence", operation,
        "-depth", "16", "-endian", "MSB", "rgb:-"];

    const result = runMagickCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0 });
    const output = Buffer.from("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : []);
    expect(output.toString("hex")).toBe(expected);
});
