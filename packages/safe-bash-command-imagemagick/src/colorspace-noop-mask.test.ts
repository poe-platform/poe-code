import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI preserves both translucent sRGB pixels.

for (const width of [1, 1025])
for (const selection of ["region", "write-mask", "none"] as const)
it.each([
    { operation: [] },
    { operation: ["-colorspace", "sRGB"] },
    { operation: ["-set", "colorspace", "sRGB"] },
])(
    `sync, ${width} pixels per input, ${selection}: preserves current colorspace with $operation`, async ({ operation }) => {

        const files = new Map<string, Uint8Array>();
        const argv = ["-size", `${width}x1`, "xc:#20406080", "xc:#804020c0", "+append",
            ...(selection === "none" ? [] : [`-${selection}`, selection === "region" ? "1x1+1+0" : "xc:white"]),
            ...operation, ...(selection === "none" ? [] : [`+${selection}`]), "-depth", "8", "rgba:-"];
        const stdout: Uint8Array[] = [];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(stdout);
        expect(Buffer.from(bytes).toString("hex")).toBe("20406080".repeat(width) + "804020c0".repeat(width));
    });
