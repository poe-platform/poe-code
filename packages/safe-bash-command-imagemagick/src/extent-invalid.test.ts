import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

const input = new Uint8Array(readFileSync(new URL("./fixtures/extent-grid.png", import.meta.url)));

    it.each(["2", "2x+1+0", "2@+1+0", "2+1+0@", "2%+1+0", "2+1+0%", "+1+0"])(`accepts extent %s (sync)`, async geometry => {
        const files = new Map<string, Uint8Array>();

        const argv = ["xc:red", "-background", "blue", "-extent", geometry, "-depth", "8", "rgb:/out"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        if (geometry === "2" || geometry === "2x+1+0") {
            const output = files.get("/out")!;
            expect(output).toEqual(Uint8Array.from(geometry === "2" ? [255, 0, 0, 0, 0, 255] : [0, 0, 255, 0, 0, 255]));
        }
    });

    it.each(["junk", "8x7+0+0bad", "2+1+0", "2-1-0", "7+1+1", "8x7"])(`validates extent %s before replacing a PNG (sync)`, async geometry => {
        for (const expand of [false, true]) {
            const files = new Map([["/grid.png", input.slice()], ["/out.png", input.slice()]]);

            const argv = ["/grid.png", "-background", "none",
                ...(expand ? ["-set", "option:extent-size", geometry] : []),
                "-extent", expand ? "%[option:extent-size]" : geometry, "PNG32:/out.png"];

            const result = runMagickCliSync(argv, files);
            const output = files.get("/out.png")!;
            if (geometry !== "8x7") {
                expect.soft(result.exitCode).toBe(1);
                expect.soft(result.stderr).toContain("invalid argument for option '-extent'");
                expect(output).toEqual(input);
            } else {
                expect(result.exitCode).toBe(0);
                expect(result.stderr).toBe("");
                const original = decodeImage(input), extended = decodeImage(output);
                const expected = new Uint8Array(8 * 7 * 4);
                for (let y = 0; y < original.height; y++) {
                    expected.set(original.data.subarray(y * original.width * 4, (y + 1) * original.width * 4), y * 8 * 4);
                }
                expect([extended.width, extended.height]).toEqual([8, 7]);
                expect(extended.data).toEqual(expected);
            }
        }
    });
