import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI output, as big-endian 16-bit samples.

    it.each([
        { color: "1234456789ab7ef4", operations: ["-type", "PaletteAlpha"], format: "rgba", expected: "1234456789ab7ef4" },
        { color: "ebeb0505ffff7ef4", operations: ["-type", "PaletteAlpha", "-channel", "A", "-separate", "+channel"], format: "gray", expected: "7ef4" },
        { color: "1234456789abffff", operations: ["-type", "Palette"], format: "rgba", expected: "1234456789abffff" },
        { color: "1234456789ab7ef4", operations: ["-type", "PaletteAlpha", "-unique-colors"], format: "rgba", expected: "1234456789ab7ef4" },
        { color: "1234456789ab7ef4", operations: ["-type", "TrueColorAlpha"], format: "rgba", expected: "1234456789ab7ef4" },
        { color: "1234456789abffff", operations: ["-type", "PaletteAlpha", "-channel", "A", "-separate", "+channel"], format: "gray", expected: "ffff" },
    ])(`sync: preserves canvas #$color with $operations`, async ({ color, operations, format, expected }) => {
        const keep = new TextEncoder().encode("KEEP");
        const files = new Map([["out", keep]]);

        const argv = [`xc:#${color}`, ...operations, "-depth", "16", "-endian", "MSB", `${format}:out`];

        const result = runConvertCliSync(argv, files);
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
