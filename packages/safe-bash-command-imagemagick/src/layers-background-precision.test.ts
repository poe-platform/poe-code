import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Uncovered canvas samples, with opaque red and blue source pixels unchanged.

for (const operation of [["-layers", "merge"], ["-layers", "flatten"], ["-layers", "mosaic"], ["-flatten"], ["-mosaic"]])
for (const background of ["123456789abc789a", "1111222233334444"])
it(`sync: ${operation.join(" ")} preserves RGBA16 background #${background}`, async () => {
    const merge = operation.includes("merge");
    const argv = ["(", "xc:red", "-repage", merge ? "3x1-1+0" : "3x1+0+0", ")",
        "(", "xc:blue", "-repage", merge ? "3x1+1+0" : "3x1+2+0", ")",
        "-background", `#${background}`, ...operation, "-depth", "16", "-endian", "MSB", "rgba:-"];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : new Uint8Array();
    expect(Buffer.from(bytes)).toEqual(Buffer.from(`ffff00000000ffff${background}00000000ffffffff`, "hex"));
});
