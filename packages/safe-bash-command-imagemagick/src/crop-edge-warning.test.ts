import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

    it.each([
        ["1x1+4+1", true, 4, 3, 0, 0],
        ["1x1+3+3", true, 4, 3, 0, 0],
        ["1x1+3+2", false, 1, 1, 3, 2],
        ["1x1+5+1", true, 1, 1, -1, -1],
    ] as const)(`preserves crop %s pixels, page and warnings (sync)`, async (geometry, warns, width, height, x, y) => {
        const pixels = Uint8Array.from({ length: 48 }, (_, i) => i % 4 === 3 ? 255 : i * 5);
        const input = await sharp(pixels, { raw: { width: 4, height: 3, channels: 4 } }).png().toBuffer();
        const files = new Map([["/input.png", input]]);

        const args = ["/input.png", "-crop", geometry, "PNG64:/output.png"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe(warns ? `magick: geometry does not contain image '${geometry}'\n` : "");
        const output = decodeImage(files.get("/output.png")!);
        expect([output.width, output.height]).toEqual([width, height]);
        expect(output.virtualCanvas ?? { width: 4, height: 3, x: 0, y: 0 }).toEqual({ width: 4, height: 3, x, y });
        expect(output.data).toEqual(width === 4 ? pixels : x === -1 ? new Uint8Array([255, 255, 255, 0]) : pixels.slice(-4));
    });
