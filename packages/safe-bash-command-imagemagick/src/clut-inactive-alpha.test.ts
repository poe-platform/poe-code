import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI RGBA8 results.

it.each([
    { alpha: "Activate", opaque: false, expected: "76aac870" },
    { alpha: "Discrete", opaque: false, expected: "20406070" },
    { alpha: "Deactivate", opaque: false, expected: "20406070" },
    { alpha: "", opaque: true, expected: "204060ff" },
])(`sync: CLUT lookup alpha=$alpha, opaque=$opaque`, async ({ alpha, opaque, expected }) => {
    const argv = ["(", "xc:#20406080", ")", "(", opaque ? "xc:black" : "xc:#00000020",
        opaque ? "xc:white" : "xc:#ffffffc0", "+append", ...(alpha ? ["-alpha", alpha] : []), ")",
        "-clut", "-alpha", "activate", "-depth", "8", `rgba:${"/out"}`];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const hex = Buffer.from(files.get("/out")!).toString("hex");
    expect(hex).toBe(expected);
});
