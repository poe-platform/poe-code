import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it.each([
        [10, 8, "30x25+5+4", "2x2", "14x12 34x29+5+4"],
        [7, 5, "28x22+4+3", "3x1", "13x7 34x24+4+3"],
        [10, 8, "30x25-5-4", "2x2", "14x12 34x29-5-4"],
    ] as const)(`expands the frame canvas and preserves its origin (sync): %s x %s, %s, %s`, async (width, height, page, frame, expected) => {
        const data = Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 255 : Math.floor(i / 4) + 1);
        const input = encodeImage({ width, height, data, format: "png", depth: "uchar", density: 72, channels: 4, space: "srgb", hasAlpha: false }, { format: "png" }).data;
        const files = new Map([["/in.png", input]]);

        const args = ["/in.png", "-mattecolor", "red", "-repage", page, "-frame", frame, "/out.png"];
        {
            const result = runConvertCliSync(args, files);
            expect(result.exitCode, result.stderr).toBe(0);
        }
        const output = files.get("/out.png")!;
        const actual = decodeImage(output), canvas = actual.virtualCanvas!;
        const offset = (value: number) => value < 0 ? String(value) : `+${value}`;
        expect(`${actual.width}x${actual.height} ${canvas.width}x${canvas.height}${offset(canvas.x)}${offset(canvas.y)}`).toBe(expected);

    });
