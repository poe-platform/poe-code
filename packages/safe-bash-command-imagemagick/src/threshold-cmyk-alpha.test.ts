import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick Q16-HDRI output, with raw CMYKA preserving separate ink and alpha.

    it.each([
        ["A", "10%,20%,30%,40%,80%", "904d006300", "904d006380"],
        ["A", "10%,20%,30%,40%,40%", "904d006380", "904d0063ff"],
        ["K", "10%,20%,30%,40%,80%", "904d000080", "904d006380"],
        ["K", "10%,20%,30%,40%,40%", "904d000080", "904d006380"],
        ["CMYKA", "10%,20%,30%,40%,80%", "904d000000", "ffff006380"],
        ["CMYKA", "10%,20%,30%,40%,40%", "904d000080", "ffff0063ff"],
        ["A", "10%,20%,30%,80%", "904d006300", "904d006380"],
        ["A", "35%", "904d006300", "904d006380"],
        ["A", "20000,30000,40000,50000,10000", "904d006300", "904d006380"],
    ] as const)(`sync: CMYK %s thresholds %s`, async (channel, threshold, black, white) => {
        for (const [operator, expected] of [["-black-threshold", black], ["-white-threshold", white]] as const) {
            const argv = ["xc:#446d9c80", "-colorspace", "CMYK", "-channel", channel, operator, threshold, "+channel", "-depth", "8", "cmyka:/out"];

            const files = new Map<string, Uint8Array>();

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const output = files.get("/out")!;
            expect(Buffer.from(output).toString("hex")).toBe(expected);
        }
    });
