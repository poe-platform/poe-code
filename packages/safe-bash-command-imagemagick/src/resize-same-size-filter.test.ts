import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Full RGB8 output from ImageMagick 7.1.2-35 Q16-HDRI.

    it.each([
        { options: ["-filter", "Mitchell"], geometry: "5x1!", expected: "00000000000e0000e300000e000000" },
        { options: ["-filter", "Gaussian"], geometry: "5x1!", expected: "00000000001b0000c900001b000000" },
        { options: ["-filter", "Lanczos", "-channel", "R"], geometry: "5x1!", expected: "0000000000ff000000000000000000" },
        { options: [], geometry: "5x1!", expected: "0000000000000000ff000000000000" },
        { options: ["-filter", "Mitchell", "+filter"], geometry: "5x1!", expected: "0000000000000000ff000000000000" },
        { options: ["-set", "option:filter", "Mitchell"], geometry: "5x1!", expected: "00000000000e0000e300000e000000" },
        { options: ["-filter", "Lanczos"], geometry: "7x1!", expected: "0000060000000000540000ff000054000000000006" },
        { options: ["-filter", "Lanczos", "-channel", "R"], geometry: "7x1!", expected: "0000000000000000ff000000000000000000000000" },
    ])(`matches native resize with $options at $geometry (sync)`, async ({ options, geometry, expected }) => {
        const files = new Map<string, Uint8Array>();

        const args = ["-size", "5x1", "xc:black", "-fill", "blue", "-draw", "point 2,0", ...options,
            "-resize", geometry, "+channel", "+region", "-depth", "8", "rgb:/out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
