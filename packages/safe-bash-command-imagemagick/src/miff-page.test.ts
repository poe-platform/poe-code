import { expect, it } from "vitest";
import { encodeImage } from "@poe-code/image-ast/portable";

import { runMagickCliSync } from "./index.js";

    it.each(["8x6+2+3", "8x6-2-3", "0x0+2-3"])(`sync preserves MIFF page %s without changing pixels`, async page => {
        const pixels = Uint8Array.of(18, 52, 86, 255, 171, 205, 239, 255);
        const { data } = encodeImage({ width: 2, height: 1, format: "png", space: "srgb", depth: "uchar", density: 72, channels: 4, hasAlpha: true, data: pixels }, { format: "png" });
        const files = new Map([["input.png", data]]);

        const args = ["input.png", "-repage", page, "out.miff"];
        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        const bytes = files.get("out.miff")!;
        const end = bytes.indexOf(26) + 1;
        const expectedPage = page === "0x0+2-3" ? "4x0+2-3" : page;
        expect(new TextDecoder().decode(bytes.subarray(0, end))).toContain(`page=${expectedPage}\n`);
        expect(bytes.subarray(end)).toEqual(pixels);

    });
