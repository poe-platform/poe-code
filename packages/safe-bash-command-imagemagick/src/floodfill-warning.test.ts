import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it.each(["black", "white"])(`sync: unrecognized floodfill color warns and succeeds on %s`, async background => {
        const pixel = background === "black" ? [0, 0, 0, 255] : [255, 255, 255, 255];
        const input = encodeImage({ width: 2, height: 2, data: Uint8Array.from([...pixel, ...pixel, ...pixel, ...pixel]),
            format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true
        }, { format: "png" }).data;
        const files = new Map([["p.png", input]]);

        const argv = ["p.png", "-fill", "lime",
            "-floodfill", "+0+0", "not-a-color", "PNG64:o.png"];

        let stderr = "";
        const result = runConvertCliSync(argv, files);
        if (typeof result.stderr === "string") stderr = result.stderr;
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("magick: unrecognized color `not-a-color'\n");
        const output = files.get("o.png")!;
        const expected = background === "black" ? [0, 255, 0, 255] : pixel;
        expect([...decodeImage(output).data]).toEqual([...expected, ...expected, ...expected, ...expected]);
    });
