import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    for (const colorspace of ["HSL", "Lab", "sRGB", "CMYK"]) {
        // ImageMagick 7.1.2-35 Q16-HDRI: On/Set initialize discarded alpha; Activate does not.
        it.each([
            { before: ["-alpha", "off"], mode: "on", expected: "123456ff" },
            { before: ["-alpha", "off"], mode: "set", expected: "123456ff" },
            { before: ["-alpha", "off"], mode: "activate", expected: "12345600" },
            { before: [], mode: "on", expected: "12345640" },
        ])(`sync: ${colorspace} $before then alpha $mode`, async ({ before, mode, expected }) => {
            const argv = ["xc:#12345640", "-colorspace", colorspace, ...before,
                "-alpha", mode, "-colorspace", "sRGB", "-depth", "8", "rgba:/out"];

            const files = new Map<string, Uint8Array>();

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const output = files.get("/out")!;
            expect(Buffer.from(output).toString("hex")).toBe(expected);
        });
    }
