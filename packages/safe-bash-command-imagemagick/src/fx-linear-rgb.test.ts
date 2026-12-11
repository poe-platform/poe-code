import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it.each([
        ["#010203", "RGB", undefined, "0.000303527 0.000607054 0.000910581"],
        ["#4080c0", "RGB", undefined, "0.0512695 0.215861 0.527115"],
        ["#808080", "RGB", undefined, "0.215861 0.215861 0.215861"],
        ["#010203", "sRGB", undefined, "0.00392157 0.00784314 0.0117647"],
        ["#010203", "RGB", "1", [0x14, 0x28, 0x3c, 0xffff]],
        ["#010203", "RGB", "100", [0x7c5, 0xf8a, 0x174f, 0xffff]],
    ] as const)(`sync: preserves linear RGB precision for %s %s multiply=%s`, async (color, space, multiply, expected) => {
        const files = new Map([["/out", new TextEncoder().encode("KEEP")]]);

        const args = [`xc:${color}`, "-colorspace", space, ...(multiply === undefined
            ? ["-format", "%[fx:u.r] %[fx:u.g] %[fx:u.b]", "info:/out"]
            : ["-evaluate", "multiply", multiply, "PNG64:/out"])];

        const result = runConvertCliSync(args, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("/out")!;
        expect(typeof expected === "string" ? new TextDecoder().decode(output) : [...decodeImage(output).data16!]).toEqual(expected);
    });
