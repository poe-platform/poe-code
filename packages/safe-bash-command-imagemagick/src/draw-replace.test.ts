import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    for (const fuzz of [false, true]) for (const method of ["replace", "floodfill"]) it.each([
        { primitive: "color", fill: "red", pixel: [255, 0, 0, 255] },
        { primitive: "color", fill: "#ff000080", pixel: [255, 0, 0, 128] },
        { primitive: "alpha", fill: "none", pixel: [255, 255, 255, 0] }
    ])(`sync ${method} fuzz=${fuzz}: $primitive paints the expected regions`, async ({ primitive, fill, pixel }) => {
        const right = fuzz ? [224, 224, 224, 255] : [255, 255, 255, 255];
        const input = encodeImage({ width: 3, height: 2, data: Uint8Array.from([255,255,255,255, 0,0,0,255, ...right, 255,255,255,255, 0,0,0,255, ...right]),
            format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true
        }, { format: "png" }).data;
        const files = new Map([["in.png", input], ["out.png", new TextEncoder().encode("keep")]]);

        const argv = ["in.png", "-fuzz", fuzz ? "10%" : "0", "-fill", fill, "-draw", `${primitive} 0,0 ${method}`, "PNG32:out.png"];

        const stderr = "";
        const result = runConvertCliSync(argv, files);
        expect(result.exitCode, JSON.stringify(result) + stderr).toBe(0);
        const output = files.get("out.png")!;
        expect([...decodeImage(output).data]).toEqual([...pixel, 0,0,0,255, ...(method === "replace" ? primitive === "alpha" ? [...right.slice(0, 3), 0] : pixel : right), ...pixel, 0,0,0,255, ...(method === "replace" ? primitive === "alpha" ? [...right.slice(0, 3), 0] : pixel : right)]);
    });
