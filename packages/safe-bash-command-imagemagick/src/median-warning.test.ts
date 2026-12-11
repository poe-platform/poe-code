import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        { options: ["-median", "1"], warns: true },
        { options: ["-regard-warnings", "-median", "1"], warns: true },
        { options: ["-quiet", "-median", "1"], warns: false },
        { options: ["-quiet", "-regard-warnings", "-median", "1"], warns: false },
        { options: ["-quiet", "+quiet", "-median", "1"], warns: true },
        { options: ["-median", "1", "-quiet"], warns: true },
        { options: ["-statistic", "Median", "1x1"], warns: false },
    ])(`handles median warnings without changing status or pixels via sync: $options`, async ({ options, warns }) => {
        const args = ["xc:red", ...options, "-depth", "8", "rgb:-"];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(Array.from(result.stdoutBytes ?? [])).toEqual([255, 0, 0]);
        if (warns) {
            expect(result.stderr).toContain("option has been replaced '-median'");
            expect(result.stderr).toContain('use "-statistic Median"');
        } else {
            expect(result.stderr).toBe("");
        }
    });
