import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, with the same inline two-pixel input.

it.each([
    ["0x2+1e-1+0", "4d3d5effa38392ff"],
    ["0x1e+0", "372c51ffb9949fff"],
    ["0e-1x2E+0+1E-1+0e+0", "4d3d5effa38392ff"],
    ["0e+0X1E-0+1e+0+5E-2", "372c51ffb9949fff"]
] as const)(`keeps signed exponents within unsharp fields (sync): %s`, async (geometry, expected) => {

    const files = new Map<string, Uint8Array>();
    const argv = ["xc:#504060", "xc:#a08090", "+append", "-unsharp", geometry, "-depth", "8", "rgba:/out"];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = files.get("/out")!;
    expect(Buffer.from(bytes).toString("hex")).toBe(expected);
});
