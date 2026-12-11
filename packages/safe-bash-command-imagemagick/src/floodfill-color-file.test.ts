import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it.each(["-floodfill", "+floodfill"])(`sync: %s consumes a color even when a file has the same name`, async operation => {
        const pixels = [255, 0, 0, 255, 0, 0, 255, 255, 255, 0, 0, 255];
        const input = encodeImage({ width: 3, height: 1, data: Uint8Array.from(pixels),
            format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true
        }, { format: "png" }).data;
        const color = operation === "-floodfill" ? "red" : "blue";
        for (const collision of [false, true]) {
            const files = new Map([["p.png", input], ["o.png", new TextEncoder().encode("KEEP")]]);
            if (collision) files.set(color, input);

            const argv = ["p.png", "-fill", "lime", operation, "+2+0", color, "o.png"];

            const result = runConvertCliSync(argv, files);
            expect(result.exitCode).toBe(0);

            const output = files.get("o.png")!;
            expect([...decodeImage(output).data]).toEqual([...pixels.slice(0, 8), 0, 255, 0, 255]);
            for (const name of ["o-0.png", "o-1.png"]) {
                expect(files.has(name)).toBe(false);
            }
            if (collision) expect(files.get(color)).toEqual(input);
        }
    });
