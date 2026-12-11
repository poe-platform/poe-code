import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI keeps a distinct blue endpoint at (3,3).

    for (const define of [undefined, "direction=south", "vector=0,0 0,3"]) {
        it.each([
            { size: "4x4", output: ["-precision", "20", "-format", "%[fx:p{0,3}.r],%[fx:p{3,3}.r],%k", "info:"], samples: [0, 2.2204460492503130808e-16, 5] },
            { size: "4x4", output: ["-unique-colors", "-format", "%wx%h", "info:"], expected: "5x1" },
            { size: "4x4", output: ["-unique-colors", "-depth", "8", "rgb:-"], hex: "ff0000aa00555500aa0000ff0000ff" },
            { size: "3x4", output: ["-format", "%k", "info:"], expected: "4" },
            { size: "3x4", output: ["-unique-colors", "-format", "%wx%h", "info:"], expected: "4x1" },
            { size: "3x4", output: ["-unique-colors", "-depth", "8", "rgb:-"], hex: "ff0000aa00555500aa0000ff" },
        ])(`sync, ${define ?? "default"}: $size $output`, async ({ size, output, expected, hex, samples }) => {
            const argv = ["-size", size, ...(define ? ["-define", `gradient:${define}`] : []), "gradient:red-blue", ...output];

            const files = new Map<string, Uint8Array>();
            let bytes: Uint8Array;
            {
                const result = runMagickCliSync(argv, files);
                expect(result).toMatchObject({ exitCode: 0, stderr: "" });
                bytes = hex ? result.stdoutBytes! : new TextEncoder().encode(result.stdout);
            }
            if (samples) expect(new TextDecoder().decode(bytes).split(",").map(Number)).toEqual(samples);
            else expect(hex ? Buffer.from(bytes).toString("hex") : new TextDecoder().decode(bytes)).toBe(hex ?? expected);
        });
    }
