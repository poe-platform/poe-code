import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, raw RGBA with explicit little-endian export.

    it.each([
        { depth: 8, channel: "G", solarize: true, expected: "75552f60" },
        { depth: 16, channel: "G", solarize: true, expected: "f5743855af2e6060" },
        { depth: 8, channel: "G", solarize: false, expected: "80562360" },
        { depth: 16, channel: "G", solarize: false, expected: "8080565623236060" },
        { depth: 8, channel: "B", solarize: true, expected: "80562360" },
        { depth: 16, channel: "B", solarize: true, expected: "8080565623236060" },
    ])(`sync: matches HSL channel $channel solarize=$solarize at depth $depth`, async ({ depth, channel, solarize, expected }) => {
        const argv = ["xc:#80562360", "-colorspace", "HSL", "-channel", channel,
            ...(solarize ? ["-solarize", "40%"] : []), "+channel", "-colorspace", "sRGB",
            "-depth", String(depth), "-endian", "LSB", "rgba:/out"];
        const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

        const stderr = "";
        const result = runConvertCliSync(argv, files);
        expect(result.exitCode, stderr).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
