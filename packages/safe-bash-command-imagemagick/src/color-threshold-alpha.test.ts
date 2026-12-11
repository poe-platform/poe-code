import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const input = Buffer.from("404080207f8081800080ff00fea09fff", "hex");

// ImageMagick 7.1.2-35 Q16-HDRI retains Discrete alpha for range comparisons.

    for (const format of ["gray", "rgba"]) {
        it.each([
            { settings: [], expected: "000000ff" },
            { settings: ["-alpha", "discrete"], expected: "000000ff" },
            { settings: ["-alpha", "off"], expected: "ffffffff" },
            { settings: ["-alpha", "deactivate"], expected: "ffffffff" },
            { settings: ["-alpha", "discrete", "-channel", "RGB"], expected: "ffffffff" },
            { settings: ["-alpha", "discrete", "-channel", "A"], expected: "000000ff" },
            { settings: ["-alpha", "off", "-alpha", "discrete"], expected: "ffffffff" },
            { settings: ["-alpha", "disassociate"], expected: "000000ff" },
        ])(`sync ${format}: tests retained alpha with $settings and emits an opaque mask`, async ({ settings, expected }) => {
            const files = new Map([["/a.raw", input]]);

            const argv = ["-size", "4x1", "-depth", "8", "rgba:/a.raw", ...settings,
                "-color-threshold", "black-white", "-depth", "8", `${format}:-`];

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode, result.stderr).toBe(0);
            expect(result.stderr).toBe("");
            const mask = Buffer.from(expected, "hex");
            expect(Buffer.from(result.stdoutBytes ?? result.stdout)).toEqual(format === "gray" ? mask
                : Buffer.from([...mask].flatMap(value => [value, value, value, 255])));
        });
    }
