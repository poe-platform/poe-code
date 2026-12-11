import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Complete stdout from ImageMagick 7.1.2-35 Q16-HDRI, including sRGB controls.

    it.each([
        { input: "#808080", space: "LinearGray", channel: "R", output: "info", after: [], expected: "Gray|gray  1.0" },
        { input: "#808080", space: "LinearGray", channel: "R", output: "rgba", after: ["-colorspace", "sRGB"], expected: "374237423742ffff" },
        { input: "#80808040", space: "RGB", channel: "A", output: "info", after: [], expected: "Gray|gray  1.0" },
        { input: "#80808040", space: "RGB", channel: "A", output: "rgba", after: ["-colorspace", "sRGB"], expected: "404040404040ffff" },
        { input: "#808080", space: "LinearGray", channel: "R", output: "gray", after: [], expected: "3742" },
        { input: "#808080", space: "sRGB", channel: "R", output: "rgba", after: ["-colorspace", "sRGB"], expected: "808080808080ffff" },
        { input: "#80808040", space: "sRGB", channel: "A", output: "rgba", after: ["-colorspace", "sRGB"], expected: "404040404040ffff" },
        { input: "#80808040", space: "RGB", channel: "A", output: "info", after: [], format: "%[colorspace]|%[gamma]", expected: "Gray|1" },
        { input: "#80808040", space: "RGB", channel: "A", output: "info", after: ["-colorspace", "sRGB"], format: "%[colorspace]|%[gamma]", expected: "sRGB|0.454545" },
        { input: "#80808040", space: "RGB", channel: "A", output: "rgba", after: ["-poly", "1,1"], expected: "404040404040ffff" },
        { input: "#80808040", space: "RGB", channel: "A", output: "rgba", after: ["-evaluate-sequence", "Mean"], expected: "404040404040ffff" }
    ])(`sync: separates $space $channel into $output, after=$after`, async ({ input, space, channel, output, after, expected, format = "%[colorspace]|%[channels]" }) => {
        const argv = [`xc:${input}`, "-colorspace", space, "-channel", channel, "-separate", "+channel",
            ...after,
            ...(output === "info" ? ["-format", format] : ["-depth", "16", "-endian", "MSB"]),
            `${output}:${"out"}`];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = Buffer.from(files.get("out")!);
        expect(bytes.toString(output === "info" ? "utf8" : "hex")).toBe(expected);
    });
