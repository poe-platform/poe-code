import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    for (const operator of ["-floodfill", "+floodfill"]) {
        it.each([
            { operands: [], missing: true },
            { operands: ["+0+0"], missing: true },
            { operands: ["+0+0", "#404860"], missing: false },
            { operands: ["+0+0", "-flop"], missing: false }
        ])(`sync: ${operator} consumes required operands $operands`, async ({ operands, missing }) => {
            const pixels = [64,72,96,255, 64,72,96,255, 0,0,0,255];
            const input = encodeImage({ width: 3, height: 1, data: Uint8Array.from(pixels),
                format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true
            }, { format: "png" }).data;
            const original = new TextEncoder().encode("KEEP");
            const files = new Map([["in.png", input], ["out.png", original], ["#404860", original]]);

            const argv = ["in.png", "-fill", "lime", operator, ...operands, "PNG32:out.png"];

            let stderr = "";
            const result = runConvertCliSync(argv, files);
            if (typeof result.stderr === "string") stderr = result.stderr;
            const output = files.get("out.png")!;
            if (missing) {
                expect(result.exitCode).not.toBe(0);
                expect(stderr).toContain(`missing argument '${operator}'`);
                expect(output).toEqual(original);
            } else {
                expect(result.exitCode, stderr).toBe(0);
                const invalid = operands[1] === "-flop";
                expect(stderr).toBe(invalid ? "magick: unrecognized color `-flop'\n" : "");
                const paint = invalid ? operator === "+floodfill" : operator === "-floodfill";
                expect([...decodeImage(output).data]).toEqual(paint ? [0,255,0,255, 0,255,0,255, 0,0,0,255] : pixels);
            }
        });
    }
