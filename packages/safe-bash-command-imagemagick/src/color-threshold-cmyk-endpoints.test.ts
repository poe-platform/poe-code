import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI compares CMY endpoint components directly to sRGB samples.

    it.each([
        { colors: ["red", "cyan"], range: "cmyk(100%,0%,0%,0%)-cmyk(100%,0%,0%,0%)", mask: [255, 0] },
        { colors: ["red", "cyan"], range: "cmyk(100%,0%,0%,100%)-cmyk(100%,0%,0%,100%)", mask: [255, 0] },
        { colors: ["#345caa"], range: "cmyk(0%,0%,0%,0%)-cmyk(100%,100%,100%,100%)", mask: [255] },
        { colors: ["red", "cyan"], range: "red-red", mask: [255, 0] },
        { colors: ["red", "cyan"], range: "cyan-cyan", mask: [0, 255] },
    ])(`sync: selects sRGB $colors with $range`, async ({ colors, range, mask }) => {
        const argv = [...colors.map(color => `xc:${color}`), "+append", "-color-threshold", range, "-depth", "8", "gray:-"];

        const stdout: number[] = [];
        let stderr = "";
        const result = runMagickCliSync(argv, new Map());
        if ("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array) stdout.push(...result.stdoutBytes);
        if (typeof result.stderr === "string") stderr = result.stderr;
        expect(result.exitCode).toBe(0);
        expect(stderr).toBe("");
        expect(stdout).toEqual(mask);
    });
