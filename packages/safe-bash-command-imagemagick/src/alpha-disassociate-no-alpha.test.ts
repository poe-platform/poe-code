import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Complete stdout from ImageMagick 7.1.2-35 Q16-HDRI, including controls.
const cases = [
    { color: "#123456", operators: ["-alpha", "Disassociate"], hex: "ffffffffffffffff", channels: "srgb  4.0" },
    { color: "#000100010001", operators: ["-alpha", "Disassociate"], hex: "ffffffffffffffff", channels: "srgb  4.0" },
    { color: "#123456ff", operators: ["-alpha", "Disassociate"], hex: "121234345656ffff", channels: "srgb  4.0" },
    { color: "#123456", operators: [], hex: "121234345656ffff", channels: "srgb  3.0" },
    { color: "#000100010001", operators: [], hex: "000100010001ffff", channels: "srgb  3.0" },
];

    for (const output of ["rgba", "info"] as const) {
        it.each(cases)(`sync: ${output} for $color $operators`, async ({ color, operators, hex, channels }) => {
            const argv = [`xc:${color}`, ...operators, ...(output === "rgba"
                ? ["-depth", "16", "-endian", "MSB", `rgba:${"/out"}`]
                : ["-format", "%[channels]", "info:-"])];

            const files = new Map<string, Uint8Array>();

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const actual = output === "info" && true ? result.stdout
                : Buffer.from(files.get("/out")!).toString("hex");
            expect(actual).toBe(output === "rgba" ? hex : channels);
        });
    }
