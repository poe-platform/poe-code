import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI retains a zero-valued mask from either input.

for (const operation of ["Mean", "Max"])
for (const masked of ["none", "first", "second"])
for (const clear of [false, true])
for (const output of ["rgba", "channels"]) {
    it(`retains sequence ${operation} mask: ${masked}, clear=${clear}, ${output}, sync`, async () => {
        const files = new Map<string, Uint8Array>();

        const argv = ["(", "xc:red", ...(masked === "first" ? ["-write-mask", "xc:white"] : []), ")",
            "(", "xc:blue", ...(masked === "second" ? ["-write-mask", "xc:white"] : []), ")",
            "-evaluate-sequence", operation, ...(clear ? ["+write-mask"] : []),
            ...(output === "rgba" ? ["-depth", "8", "rgba:out"] : ["-format", "%[channels]", "info:out"])];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = files.get("out")!;
        const retained = masked !== "none" && !clear;
        expect(Buffer.from(bytes).toString(output === "rgba" ? "hex" : "utf8")).toBe(output === "rgba"
            ? (operation === "Mean" ? "800080" : "ff00ff") + (retained ? "00" : "ff")
            : `srgb  ${retained ? 4 : 3}.0`);
    });
}
