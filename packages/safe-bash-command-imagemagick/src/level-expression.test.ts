import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

const samples = [0, 1, 16384, 32768, 49151, 65534, 65535].flatMap(value => [value, value, value, 65535]);
const input = encodeImage({ width: 7, height: 1, format: "png", space: "srgb", channels: 3,
    density: 72, hasAlpha: false, depth: "ushort", data16: Uint16Array.from(samples),
    data: Uint8Array.from(samples, value => Math.round(value / 257)) }, { format: "png" }).data;

    for (const operator of ["+level", "-level"] as const) {
        it.each([
            { before: [], literal: "20,65%" },
            { before: ["-resize", "5x1!"], literal: "18,65%" }
        ])(`expands ${operator} endpoints using the current image via sync: $before`, async ({ before, literal }) => {
            const outputs: Uint16Array[] = [];
            for (const geometry of [literal, "%[fx:w+13],65%"]) {
                const files = new Map([["/in.png", input]]);

                const argv = ["/in.png", ...before, operator, geometry, "PNG48:/out.png"];

                const result = runConvertCliSync(argv, files);
                expect(result.exitCode).toBe(0);
                const output = decodeImage(files.get("/out.png")!);
                expect(output.depth).toBe("ushort");
                outputs.push(output.data16!);
            }
            expect(outputs[1]).toEqual(outputs[0]);
            if (operator === "+level" && before.length === 0) {
                // ImageMagick 7 Q16-HDRI reference for both complete geometry arguments.
                expect(Array.from(outputs[1]!)).toEqual(
                    [13107, 13107, 20480, 27853, 35225, 42597, 42598].flatMap(value => [value, value, value, 65535])
                );
            }
        });
    }
