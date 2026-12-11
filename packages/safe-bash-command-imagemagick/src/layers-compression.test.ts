import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// The reported RLE cases match ImageMagick 7.1.2-35 Q16-HDRI.

    for (const operation of [[], ["-flatten"], ["-mosaic"], ["-layers", "merge"], ["-layers", "flatten"], ["-layers", "mosaic"]]) {
        it.each([
            { name: "explicit RLE", inputs: ["xc:#804020", "-compress", "RLE"], expected: "RLE|RLE", binary: false },
            { name: "default", inputs: ["xc:#804020"], expected: "Undefined|Undefined", binary: false },
            { name: "first frame compression", inputs: ["(", "xc:#804020", "-compress", "RLE", ")", "(", "xc:blue", "-compress", "Zip", ")"], expected: operation.length ? "RLE|RLE" : "RLE|RLEZip|Zip", binary: false },
            { name: "MIFF encoding control", inputs: ["xc:#804020", "-compress", "RLE"], expected: "RLE", binary: true },
        ])(`sync: ${operation.join(" ") || "unmerged control"} preserves $name`, async ({ inputs, expected, binary }) => {
            const argv = ["-respect-parentheses", ...inputs, ...operation,
                ...(binary ? ["miff:-"] : ["-format", "%C|%[compression]", "info:"])];

            const result = runMagickCliSync(argv, new Map());
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            if (binary) {
                const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
                const end = bytes.indexOf(26) + 1;
                expect(new TextDecoder().decode(bytes.subarray(0, end))).toContain("compression=RLE\n");
            } else {
                const stdout = result.stdout;
                expect(stdout).toBe(expected);
            }
        });
    }
