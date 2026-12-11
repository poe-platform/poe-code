import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: a single selected channel is Gray and retains alpha.

    it.each([
        { space: "sRGB", expression: "r", output: "info", after: [], expected: "Gray|graya 2.0|Grayscale" },
        { space: "RGB", expression: "alpha", output: "info", after: [], expected: "Gray|graya 2.0|Grayscale" },
        { space: "RGB", expression: "alpha", output: "rgba", after: ["-colorspace", "sRGB"], expected: "c0c0c0c0" },
        { space: "HSL", expression: "r", output: "rgba", after: ["-colorspace", "sRGB"], expected: "9c9c9cc0" },
        { space: "sRGB", expression: "g,r", output: "info", after: [], expected: "sRGB|srgba 4.0|PaletteAlpha" },
        { space: "sRGB", expression: "r", output: "rgba", after: [], expected: "202020c0" },
    ])(`sync: selects $space $expression into $output, after=$after`, async ({ space, expression, output, after, expected }) => {
        const argv = ["xc:#204080c0", "-colorspace", space, "-channel-fx", expression, ...after,
            ...(output === "info" ? ["-format", "%[colorspace]|%[channels]|%[type]"] : ["-depth", "8"]), `${output}:-`];

        const files = new Map<string, Uint8Array>();

        let bytes: Buffer;
        {
            const result = runMagickCliSync(argv, files);
            expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            bytes = Buffer.from(result.stdoutBytes ?? result.stdout);
        }
        expect(bytes.toString(output === "info" ? "utf8" : "hex")).toBe(expected);
    });
