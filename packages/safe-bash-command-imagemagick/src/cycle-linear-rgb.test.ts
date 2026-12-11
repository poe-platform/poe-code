import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI exit status and RGBA bytes.

    it.each([
        { quantize: true, shifts: [], expected: "114477ff2233ddff" },
        { quantize: true, shifts: [0], expected: "114477ff2233ddff" },
        { quantize: true, shifts: [1], expected: "2233ddff114477ff" },
        { quantize: true, shifts: [1, -1], expected: "114477ff2233ddff" },
        { quantize: false, shifts: [1], expected: "2233ddff114477ff" },
    ])(`sync: preserves palette precision (linear=$quantize, shifts=$shifts)`, async ({ quantize, shifts, expected }) => {

        const files = new Map<string, Uint8Array>();
        const argv = ["xc:#114477ff", "xc:#2233ddff", "+append", ...(quantize ? ["-quantize", "RGB"] : []), "+dither", "-colors", "4", ...shifts.flatMap(shift => ["-cycle", String(shift)]), "-colorspace", "sRGB", "-depth", "8", "rgba:out"];

        const result = runMagickCliSync(argv, files);
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
        const bytes = files.get("out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(expected);
    });
