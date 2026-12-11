import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: inactive alpha must not erase visible color boundaries.

    it.each([
        { alpha: ["-alpha", "off"], method: "floodfill", expected: "ff0000ff000000ff204060ff" },
        { alpha: ["-alpha", "off"], method: "replace", expected: "ff0000ff000000ffff0000ff" },
        { alpha: ["-alpha", "off"], method: "point", expected: "ff0000ff000000ff204060ff" },
        { alpha: [], method: "floodfill", expected: "ff0000ff000000ff20406080" },
        { alpha: [], method: "replace", expected: "ff0000ff000000ffff0000ff" },
        { alpha: ["-alpha", "opaque"], method: "floodfill", expected: "ff0000ff000000ff204060ff" }
    ])(`sync: color $method with $alpha respects visible color boundaries`, async ({ alpha, method, expected }) => {
        const files = new Map<string, Uint8Array>();

        const argv = ["xc:#20406080", "xc:#000000ff", "xc:#20406080", "+append", ...alpha,
            "-fill", "red", "-draw", `color 0,0 ${method}`, "-depth", "8", "rgba:out"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = files.get("out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
