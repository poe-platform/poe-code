import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const input = Buffer.concat([Buffer.from("P6\n5 3\n255\n"), Buffer.from(Array.from({ length: 45 }, (_, index) => (index * 13 + 7) % 256))]);
const opacity = ["-format", "%[fx:p{0,0}.a]", "info:/out"];
const shadow = ["-shadow", "70x0+0+0"];

// ImageMagick 7.1.2-35 Q16-HDRI replaces Copy's unblended alpha with opaque samples.

    it.each([
        { source: "in.ppm", operators: ["-alpha", "copy"], output: opacity, expected: "0.0712702" },
        { source: "in.ppm", operators: ["-alpha", "copy", ...shadow], output: opacity, expected: "0.0498891" },
        ...["deactivate", "discrete"].flatMap(alpha => [
            { source: "in.ppm", operators: ["-alpha", "copy", "-alpha", alpha], output: opacity, expected: "1" },
            { source: "in.ppm", operators: ["-alpha", "copy", "-alpha", alpha, ...shadow], output: opacity, expected: "0.7" },
            { source: "in.ppm", operators: ["-alpha", "copy", "-alpha", alpha, "-alpha", "activate"], output: opacity, expected: "1" },
            { source: "xc:#33669940", operators: ["-alpha", alpha, ...shadow], output: ["-depth", "8", "rgba:/out"], expected: Uint8Array.of(255, 255, 255, 45) }
        ])
    ])(`sync: $source after $operators`, async ({ source, operators, output, expected }) => {
        const argv = [source, ...operators, ...output];
        const files = new Map<string, Uint8Array>([["in.ppm", input]]);

        const result = runMagickCliSync(argv, files);
        expect({ ...result }).toEqual({ exitCode: 0, stdout: "", stderr: "" });
        const bytes = files.get("/out")!;
        expect(bytes).toEqual(typeof expected === "string" ? new TextEncoder().encode(expected) : expected);
    });
