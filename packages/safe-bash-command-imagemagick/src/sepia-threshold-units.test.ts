import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, blue PNG input, decoded 8-bit RGBA output.

    it.each([
        ["80", [255, 255, 18, 255]],
        ["80x20%", [255, 255, 18, 255]],
        ["80,20%", [255, 255, 18, 255]],
        ["80 %", [255, 255, 18, 255]],
        ["80!%", [255, 255, 18, 255]],
        ["80%", [57, 29, 24, 255]],
        ["80%!", [57, 29, 24, 255]],
        ["80%x20", [57, 29, 24, 255]],
        ["80% ", [57, 29, 24, 255]],
        [" 80%", [57, 29, 24, 255]],
        ["8e+1%!", [57, 29, 24, 255]],
    ] as const)(`sync: reads the first threshold's unit in %j`, async (threshold, expected) => {
        const input = await sharp({ create: { width: 1, height: 1, channels: 3, background: "blue" } }).png().toBuffer();
        const files = new Map([["/in.png", input]]);

        const argv = ["/in.png", "-sepia-tone", threshold, "PNG32:/out.png"];
        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("/out.png")!;
        expect(Array.from(decodeImage(output).data)).toEqual(expected);
    });
