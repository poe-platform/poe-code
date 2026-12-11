import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

    it.each(["junk", "+2+3", "60xjunk", "junkx2", "x", "", "Infinity"])(`rejects invalid shadow geometry %s without writing output (sync)`, async geometry => {
        const files = new Map<string, Uint8Array>();

        for (const existing of [false, true]) {
            const original = Uint8Array.of(1, 2, 3);
            if (existing) {
                files.set("/out.png", original);

            }
            const args = ["-size", "5x4", "xc:red", "-shadow", geometry, "/out.png"];
            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(1);
            expect(result.stderr).toContain("invalid argument for option '-shadow'");
            expect(files.get("/out.png")).toEqual(existing ? original : undefined);
        }
    });

    it.each(["60x0+1+2", "6e1x0+1+2"])(`preserves valid shadow geometry %s (sync)`, async geometry => {
        const files = new Map<string, Uint8Array>();

        const args = ["-size", "5x4", "xc:none", "-fill", "red", "-draw", "rectangle 1,1 3,2", "-shadow", geometry, "/out.png"];
        const result = runMagickCliSync(args, files);
        expect(result.exitCode, result.stderr).toBe(0);
        const image = decodeImage(files.get("/out.png")!);
        expect([image.width, image.height]).toEqual([5, 4]);
        expect(image.virtualCanvas).toEqual({ width: 6, height: 6, x: 1, y: 2 });
        expect(image.data[(1 * 5 + 1) * 4 + 3]).toBe(153);
    });
