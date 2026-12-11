import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

    it.each(["banana", "3x2oops", "3x2+q+1", "", "3x2+0+0"])(`validates crop %j before writing output (sync)`, async geometry => {
        const pixels = Uint8Array.from({ length: 35 }, (_, i) => i + 1);
        const input = new Uint8Array([...new TextEncoder().encode("P5\n7 5\n255\n"), ...pixels]);
        const original = await sharp({ create: { width: 1, height: 1, channels: 4, background: "magenta" } }).png().toBuffer();
        for (const output of ["/tile-%02d.png", "/out.png"]) {
            const files = new Map([["/in.pgm", input], ["/out.png", original]]);

            const args = ["/in.pgm", "-crop", geometry, output];

            const result = runMagickCliSync(args, files);
            const valid = geometry === "3x2+0+0";
            expect(result.exitCode).toBe(valid ? 0 : 1);
            expect(result.stderr).toBe(valid ? "" : `magick: invalid argument for option '-crop': ${geometry}\n`);

            if (!valid) {
                expect([...files.keys()].sort()).toEqual(["/in.pgm", "/out.png"]);
                expect(files.get("/out.png")).toEqual(original);
            } else {
                const image = decodeImage(files.get(output === "/out.png" ? output : "/tile-00.png")!);
                expect([image.width, image.height]).toEqual([3, 2]);
                expect(image.virtualCanvas).toEqual({ width: 7, height: 5, x: 0, y: 0 });
                expect([...image.data].filter((_, i) => i % 4 === 0)).toEqual([1, 2, 3, 8, 9, 10]);
            }
        }
    });
