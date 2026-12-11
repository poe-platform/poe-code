import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

    it.each([true, false])(`sync: requires an image before remap (early=%s)`, async early => {
        const input = await sharp(Uint8Array.of(200, 200, 200), { raw: { width: 1, height: 1, channels: 3 } }).png().toBuffer();
        const palette = await sharp(Uint8Array.of(0, 0, 0, 255, 255, 255), { raw: { width: 2, height: 1, channels: 3 } }).png().toBuffer();
        const keep = new TextEncoder().encode("KEEP");
        const files = new Map([["input.png", input], ["palette.png", palette], ["early.png", keep]]);

        const argv = ["+dither", ...(early ? ["-remap", "palette.png", "input.png"] : ["input.png", "-remap", "palette.png"]), "PNG24:early.png"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(early ? 1 : 0);
        const output = files.get("early.png")!;
        if (early) {
            expect(result.stderr).toContain("no images found for operation '-remap'");
            expect(output).toEqual(keep);
        } else {
            expect(Array.from(decodeImage(output).data)).toEqual([255, 255, 255, 255]);
        }
    });
