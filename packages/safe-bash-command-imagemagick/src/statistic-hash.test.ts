import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, raw gray8 in row-major order.

it.each([
    { statistic: "Mean", geometry: "2x1#", expected: "0c30a786223b2c4300096883" },
    { statistic: "Mean", geometry: "2x1", expected: "0c30a786223b2c4300096883" },
    { statistic: "Mean", geometry: "2x2#", expected: "0c30a78617366a6511224a63" },
    { statistic: "Mean", geometry: "2x2", expected: "0c30a78617366a6511224a63" },
    { statistic: "Maximum", geometry: "2x1#", expected: "0c54fafa225454820012bebe" },
    { statistic: "Maximum", geometry: "2x1", expected: "0c54fafa225454820012bebe" },
    { statistic: "Maximum", geometry: "2x2#", expected: "0c54fafa2254fafa2254bebe" },
    { statistic: "Maximum", geometry: "2x2", expected: "0c54fafa2254fafa2254bebe" },
])(`sync: preserves the $statistic $geometry window`, async ({ statistic, geometry, expected }) => {
    const input = Buffer.from("50350a3420330a3235350a0c54fa12225404820012be48", "hex");

    const files = new Map([["/in.pgm", input]]);

    const args = ["/in.pgm", "-statistic", statistic, geometry, "-depth", "8", "gray:-"];
    const stdout: number[] = [];
    let stderr = "";
    const result = runMagickCliSync(args, files);
    stderr = typeof result.stderr === "string" ? result.stderr : stderr;
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Uint8Array.from(stdout);
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
