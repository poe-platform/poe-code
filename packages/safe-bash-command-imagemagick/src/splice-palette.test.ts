import { expect, it } from "vitest";
import { encodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

const input = encodeImage({
    width: 4, height: 3,
    data: Uint8Array.from(Array.from({ length: 12 }, (_, i) => [i % 8 * 31, 40, 180, 255]).flat()),
    format: "png", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false,
}, { format: "png", pngCoder: "png8" }).data;

    it.each([
        { operation: "-splice", expected: "DirectClass sRGB Alpha 8 5x4" },
        { operation: "-chop", expected: "PseudoClass sRGB  8 3x2" },
        { operation: undefined, expected: "PseudoClass sRGB  8 4x3" },
    ])(`reports native palette storage class after $operation, sync`, async ({ operation, expected }) => {
        const files = new Map([["pal.png", input], ["out", new TextEncoder().encode("KEEP")]]);

        const args = ["pal.png", "-background", "none", ...(operation ? [operation, "1x1+1+1"] : []), "-format", "%r %z %wx%h", "info:out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("");
        const bytes = files.get("out")!;
        expect(new TextDecoder().decode(bytes)).toBe(expected);
    });
