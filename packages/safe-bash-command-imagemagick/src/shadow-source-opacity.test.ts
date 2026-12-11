import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, raw RGBA8.

    it.each([
        { multiplier: 1, pixel: "ffffff2d" },
        { multiplier: 2, pixel: "ffffff5a" },
        { multiplier: 6, pixel: "ffffffb3" },
    ])(`sync: bounds source alpha before applying shadow strength after multiplying by $multiplier`, async ({ multiplier, pixel }) => {
        const argv = ["xc:#33669940", "-channel", "A", "-evaluate", "multiply", String(multiplier),
            "+channel", "-shadow", "70x0+0+0", "-depth", "8", "rgba:-"];

        const result = runMagickCliSync(argv, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(Buffer.from(result.stdoutBytes ?? result.stdout).toString("hex")).toBe(pixel);
    });
