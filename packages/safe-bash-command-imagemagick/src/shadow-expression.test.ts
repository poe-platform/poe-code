import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

    it.each(["80x0+2+1", "%[fx:80]x0+2+1", "%[fx:100-10*h]x0+2+1", "%[fx:100-10*h]x%[fx:0]+%[fx:w-1]+%[fx:h-1]", "%[shadow-size]", "%[option:shadow-size]"])(
        `expands shadow geometry %s before resolving pixels and page (sync)`, async geometry => {
            const input = encodeImage({ width: 3, height: 2,
                data: Uint8Array.from([0, 51, 102, 153, 204, 255].flatMap(alpha => [96, 160, 128, alpha])),
                format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true,
                virtualCanvas: { width: 11, height: 9, x: 4, y: 3 }
            }, { format: "png" }).data;
            const files = new Map([["/input.png", input]]);

            const args = ["/input.png", "-background", "#204060", "-set", "option:shadow-size", "80x0+2+1",
                "-shadow", geometry, "-set", "option:shadow-size", "20x3+5+5", "PNG32:/out.png"];

            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const output = decodeImage(files.get("/out.png")!);
            expect([output.width, output.height]).toEqual([3, 2]);
            expect(output.virtualCanvas).toEqual({ width: 13, height: 10, x: 6, y: 4 });
            expect([...output.data]).toEqual([0, 41, 82, 122, 163, 204].flatMap(alpha => [32, 64, 96, alpha]));
        }
    );

    it(`evaluates shadow expressions separately for each image (sync)`, async () => {
        const files = new Map<string, Uint8Array>();

        const args = ["-size", "3x2", "xc:red", "-size", "3x4", "xc:red", "-shadow", "%[fx:100-10*h]x0+0+0", "-format", "%wx%h %[fx:a]\\n", "info:"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("3x2 0.8\n3x4 0.6\n");
    });
