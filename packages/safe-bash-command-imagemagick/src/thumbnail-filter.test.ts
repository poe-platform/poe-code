import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: grid.png [-filter FILTER] -thumbnail 4x3 PNG32:out.png.
// Native `magick out.png -depth 8 rgba:-` produces three identical rows.
for (const [filter, row] of [
    [undefined, [180, 111, 140, 142, 110, 122, 169, 121, 141, 153, 118, 147, 105, 137, 133, 135]],
    ["Lanczos", [180, 111, 140, 142, 112, 122, 168, 121, 139, 153, 119, 146, 106, 137, 133, 134]],
    ["LanczosSharp", [180, 111, 140, 142, 110, 122, 169, 121, 141, 153, 118, 147, 105, 137, 133, 135]],
    ["Mitchell", [172, 113, 143, 142, 116, 124, 162, 123, 139, 149, 120, 141, 108, 140, 132, 136]]
] as const)

    it(`matches native ${filter ?? "default"} thumbnail filtering (sync)`, async () => {
        const input = readFileSync(new URL("./fixtures/thumbnail/grid.png", import.meta.url));
        const files = new Map([["grid.png", input]]);

        const args = ["grid.png", ...(filter ? ["-filter", filter] : []), "-thumbnail", "4x3", "PNG32:out.png"];
        {
            const result = runMagickCliSync(args, files);
            expect(result.exitCode, result.stderr).toBe(0);
        }
        const output = decodeImage(files.get("out.png")!);
        expect([output.width, output.height]).toEqual([4, 3]);
        expect([...output.data]).toEqual([...row, ...row, ...row]);
    });
