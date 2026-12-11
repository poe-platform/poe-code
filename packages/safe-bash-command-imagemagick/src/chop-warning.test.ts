import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick warns on missed or consuming chops, while preserving the image.

    it.each([
        ["6x5", true],
        ["5x1", true],
        ["1x3", true],
        ["2x1+6+0", true],
        ["2x1+0+4", true],
        ["2x1-3+0", true],
        ["2x1+0-2", true],
        ["2x1+5+0", false],
    ] as const)(`preserves pixels and reports chop %s warnings (sync)`, async (geometry, warns) => {
        const pixels = Uint8Array.from({ length: 60 }, (_, i) => i % 4 === 3 ? 255 : (Math.floor(i / 4) + 1) * 10);
        const input = await sharp(pixels, { raw: { width: 5, height: 3, channels: 4 } }).png().toBuffer();
        const files = new Map([["/input.png", input]]);

        const args = ["/input.png", "-chop", geometry, "/output.png"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe(warns ? `magick: geometry does not contain image '${geometry}'\n` : "");
        const output = decodeImage(files.get("/output.png")!);
        expect([output.width, output.height]).toEqual([5, warns ? 3 : 2]);
        expect(output.data).toEqual(warns ? pixels : pixels.slice(20));
    });
