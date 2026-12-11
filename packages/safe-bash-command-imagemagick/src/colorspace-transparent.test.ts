import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2 Q16-HDRI: Transparent preserves pixels and alpha traits.
const cases = [
    { name: "RGBA bytes", input: ["xc:#c0402080"], args: ["-depth", "8", "rgba:out"], expected: Buffer.from("c0402080", "hex") },
    { name: "alpha metadata", input: ["xc:#c0402080"], args: ["-format", "%[colorspace]|%[channels]", "info:out"], expected: Buffer.from("sRGB|srgba 4.0") },
    { name: "opaque metadata", input: ["xc:#c04020"], args: ["-format", "%[colorspace]|%[channels]", "info:out"], expected: Buffer.from("sRGB|srgb  3.0") },
    ...["RGB", "HSL", "Gray"].map(space => ({
        name: `${space} conversion`, input: ["xc:#c0402080", "-colorspace", space],
        args: ["-format", "%[colorspace]|%[channels]", "info:out"],
        expected: Buffer.from("sRGB|srgba 4.0"),
    })),
];

    for (const space of [undefined, "Transparent", "tRaNsPaReNt"]) {
        it.each(cases)(`sync: ${space ?? "control"} $name matches native output`, async ({ input, args, expected }) => {
            const argv = [...input, ...(space ? ["-colorspace", space] : []), ...args];
            const files = new Map<string, Uint8Array>([["out", Buffer.from("KEEP")]]);

            let stderr = "";

            const result = runMagickCliSync(argv, files);
            stderr = String(result.stderr);
            expect({ exitCode: result.exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
            const output = files.get("out")!;
            expect(Buffer.from(output)).toEqual(!space && input.length > 1
                ? Buffer.from(`${input[2]}|${input[2] === "Gray" ? "graya 2.0" : input[2] === "RGB" ? "rgba 4.0" : "hsla 4.0"}`) : expected);
        });
    }
