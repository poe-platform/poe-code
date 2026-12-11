import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI dimensions and complete RGB8 output.
const cases = [
    { option: "-wave", operand: "%wx4", expected: "3x7;3x7;" },
    { option: "-wave", operand: "%hx4", expected: "3x3;3x3;" },
    { option: "-wave", operand: "%nx4", expected: "3x5;3x5;" },
    { option: "-wave", operand: "%sx4", expected: "3x1;3x1;" },
    { option: "-wave", operand: "%[fx:w]x4", expected: "3x7;3x7;" },
    { option: "-wave", operand: "3x4", expected: "3x7;3x7;" },
    { option: "-swirl", operand: "%w", expected: "ff00000080000000ffff00000080000000ff" },
    { option: "-implode", operand: "%w", expected: "ff00000080000000ffff00000080000000ff" },
    { option: "-spread", operand: "%w", expected: "ff0000ff0000008000" },
];

it.each(cases)(`sync: expands $option $operand`, async ({ option, operand, expected }) => {
    const files = new Map<string, Uint8Array>();

    const dimensions = option === "-wave";
    const args = ["xc:red", "xc:green", "xc:blue", "+append",
        ...(option === "-spread" ? ["-seed", "2", "-virtual-pixel", "tile", "-interpolate", "nearest"] : ["-duplicate", "1"]),
        "-background", "black", option, operand,
        ...(dimensions ? ["-format", "%wx%h;", "info:"] : ["-depth", "8", "rgb:/output"])];

    const result = runMagickCliSync(args, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const output = dimensions ? (result.stdout)
        : Buffer.from(files.get("/output")!).toString("hex");
    expect(output).toBe(expected);
});
