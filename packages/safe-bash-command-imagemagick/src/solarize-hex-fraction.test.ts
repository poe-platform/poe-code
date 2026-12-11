import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, complete big-endian RGBA stdout.

    it.each([
        ["#28f62a003000ffff", "+0x10.8%", "28f62a00cfffffff"],
        ["#100020003000ffff", "+0x10.8%", "10002000cfffffff"],
        ["#28f62a003000ffff", "16.5%", "28f62a00cfffffff"],
        ["#28f62a003000ffff", "0x10.8%", "d709d5ffcfffffff"],
        ["#28f62a003000ffff", "+0x10%", "d709d5ffcfffffff"],
    ] as const)(`sync: solarizes %s at %s`, async (color, threshold, expected) => {
        const argv = [`xc:${color}`, "-channel", "RGB", "-solarize", threshold, "+channel", "-depth", "16", "-endian", "MSB", "rgba:-"];

        const stdout = "";
        const result = runMagickCliSync(argv, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? Buffer.from(result.stdoutBytes).toString("hex") : stdout).toBe(expected);
    });
