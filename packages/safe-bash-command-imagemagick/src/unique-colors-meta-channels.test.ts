import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Match native ImageMagick palette dimensions without assuming newly initialized meta values.

    it.each([
        { size: "4x2", first: "xc:white", sixth: false, extractions: 1, channel: "10", expected: "1x1" },
        { size: "4x2", first: "xc:white", sixth: true, extractions: 1, channel: "11", expected: "1x1" },
        { size: "4x2", first: "xc:white", sixth: false, extractions: 2, channel: "10", expected: "1x1" },
        { size: "4x2", first: "xc:white", sixth: true, extractions: 2, channel: "11", expected: "1x1" },
        { size: "4x2", first: "xc:white", sixth: false, extractions: 1, channel: "R", expected: "1x1" },
        { size: "4x2", first: "xc:white", sixth: false, extractions: 0, channel: "10", expected: "4x2" },
        { size: "4x2", first: "gradient:", sixth: false, extractions: 1, channel: "10", expected: "2x1" },
        { size: "2x4", first: "gradient:", sixth: true, extractions: 2, channel: "11", expected: "4x1" },
    ])(`uses palette dimensions for separated channels (sync): $size $first sixth=$sixth extractions=$extractions channel=$channel`, async ({ size, first, sixth, extractions, channel, expected }) => {
        const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

        const args = ["-size", size, first, "xc:white", "xc:white", "xc:white", "gradient:", ...(sixth ? ["xc:white"] : []),
            "-combine", ...Array<string>(extractions).fill("-unique-colors"), "-channel", channel, "-separate", "+channel", "-format", "%wx%h", "info:/out"];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stdout).toBe("");
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        expect(new TextDecoder().decode(output)).toBe(expected);
    });
