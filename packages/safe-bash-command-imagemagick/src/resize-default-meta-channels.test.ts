import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, including the small liquid-rescale fallback.

    it.each([
        { operation: ["-resize", "2x2!"], separate: true, format: "gray", expected: "3a3ac5c5" },
        { operation: ["-liquid-rescale", "2x2!"], separate: true, format: "gray", expected: "3a3ac5c5" },
        { operation: ["-resize", "4x3!"], separate: true, format: "gray", expected: "1616161680808080e9e9e9e9" },
        { operation: ["-liquid-rescale", "3x2!"], separate: true, format: "info", expected: "3x2|Gray|gray  2.1" },
        { operation: ["-liquid-rescale", "2x3!"], separate: true, format: "info", expected: "2x3|Gray|gray  2.1" },
        { operation: ["-liquid-rescale", "2x2!"], separate: false, format: "info", expected: "2x2|sRGB|srgba 5.1" },
        { operation: ["-liquid-rescale", "4x3!"], separate: true, format: "gray", expected: "55555555aaaaaaaaffffffff" },
        { operation: [], separate: true, format: "gray", expected: "00000000005555555555aaaaaaaaaaffffffffff" },
    ])(`sync: $operation separate=$separate $format`, async ({ operation, separate, format, expected }) => {

        const files = new Map<string, Uint8Array>();
        const args = ["-size", "5x4", "xc:black", "xc:black", "xc:black", "xc:white", "gradient:black-white", "-combine",
            ...operation, ...(separate ? ["-channel", "Meta0", "-separate", "+channel"] : []),
            "-depth", "8", "-format", "%wx%h|%[colorspace]|%[channels]", `${format}:${"/out"}`];

        const result = runMagickCliSync(args, files);
        expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
        const output = Buffer.from(files.get("/out")!);
        expect(output.toString(format === "gray" ? "hex" : "utf8")).toBe(expected);
    });
