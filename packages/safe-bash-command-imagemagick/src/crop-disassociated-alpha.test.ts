import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const raster = ["xc:#11223340", "xc:#a0b0c080", "xc:#405060c0", "+append", "(",
    "xc:#d070a060", "xc:#3090a090", "xc:#e0a0f0b0", "+append", ")", "-append"];
const separate = ["-channel", "A", "-separate", "+channel"];
const activate = ["-alpha", "activate", "-alpha", "extract"];

// Native ImageMagick 7.1.2-35 Q16-HDRI, complete big-endian 16-bit output.

    it.each([
        { operation: ["-crop", "1x1+1+0"], finish: separate, expected: "0000" },
        { operation: ["-crop", "1x1+1+0"], finish: activate, expected: "0000" },
        { operation: ["-crop", "1x1+1+0"], text: true, expected: "srgb  3.0" },
        { operation: ["-crop", "3x2+0+0"], finish: separate, expected: "000000000000000000000000" },
        { operation: ["-crop", "3x2+0+0"], finish: activate, expected: "000000000000000000000000" },
        { operation: ["-trim"], finish: separate, expected: "000000000000000000000000" },
        { operation: ["-trim"], finish: activate, expected: "000000000000000000000000" },
        { operation: ["-trim"], text: true, expected: "srgb  3.0" },
        { alpha: "Discrete", operation: ["-crop", "1x1+1+0"], finish: separate, expected: "8080" },
        { alpha: "Discrete", operation: ["-trim"], finish: separate, expected: "40408080c0c060609090b0b0" },
        { small: true, operation: ["-roll", "+1+0"], finish: separate, expected: "00000000" },
        { small: true, operation: [], finish: activate, expected: "40408080" },
    ])(`sync: $alpha $operation then $finish (channels=$text)`, async ({ alpha = "Disassociate", operation, finish = [], text, small, expected }) => {
        const argv = [...(small ? ["xc:#11223340", "xc:#a0b0c080", "+append"] : raster),
            "-alpha", alpha, ...operation, ...finish,
            ...(text ? ["-format", "%[channels]"] : ["-depth", "16", "-endian", "MSB"]),
            `${text ? "info" : "gray"}:${"/out"}`];

        const files = new Map<string, Uint8Array>();

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = Buffer.from(files.get("/out")!).toString(text ? "utf8" : "hex");
        expect(output).toBe(expected);
    });
