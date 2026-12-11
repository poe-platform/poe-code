import { expect, it } from "vitest";
import { encodeImage } from "@poe-code/image-ast/portable";

import { runMagickCliSync } from "./index.js";

    it.each(["PixelsPerInch", "PixelsPerCentimeter", "Undefined"])(`preserves both MIFF resolution axes and %s units in sync`, async units => {
        const input = encodeImage({ width: 2, height: 1, format: "png", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false,
            data: Uint8Array.of(18, 52, 86, 255, 171, 205, 239, 255) }, { format: "png" }).data;
        const files = new Map([["rgb.png", input]]);

        const args = ["rgb.png", "-units", units, "-density", "144x72", "-write", "first.miff", "-density", "96x48", "out.miff"];
        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        for (const [path, x, y] of [["first.miff", 144, 72], ["out.miff", 96, 48]] as const) {
            const bytes = files.get(path)!;
            const header = new TextDecoder().decode(bytes.subarray(0, bytes.indexOf(26)));
            expect(header).toContain(`resolution=${x}x${y}\n`);
            expect(header).toContain(`units=${units}\n`);

        }
    });
