import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI dimensions; newly allocated samples are unspecified.
const cases = [
    { name: "extra channel", options: ["-deskew", "40%"], channel: "Meta0", expected: "5x3" },
    { name: "point-filtered extra channel", options: ["-filter", "point", "-deskew", "40%"], channel: "Meta0", expected: "5x3" },
    { name: "auto-cropped extra channel", options: ["-define", "deskew:auto-crop=true", "-deskew", "40%"], channel: "Meta0", expected: "1x1" },
    { name: "auto-cropped red control", options: ["-define", "deskew:auto-crop=true", "-deskew", "40%"], channel: "R", expected: "1x1" },
    { name: "red control", options: ["-deskew", "40%"], channel: "R", expected: "5x3" },
    { name: "unchanged extra channel", options: [], channel: "Meta0", expected: "3x1" }
];

    it.each(cases)(`keeps $name at the raster dimensions (sync)`, async ({ options, channel, expected }) => {
        const argv = ["-size", "3x1", "xc:white", "-duplicate", "3", "(", "-size", "1x1",
            "xc:#404040", "xc:#808080", "xc:#c0c0c0", "+append", ")", "-combine", ...options,
            "-channel", channel, "-separate", "+channel", "-format", "%wx%h", "info:"];

        const result = runMagickCliSync(argv, new Map());
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(expected);
    });
