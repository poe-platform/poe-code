import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { expect, it } from "vitest";
import { runConvertCliSync } from "./index.js";

    for (const channels of [[], ["-channel", "RGB"]]) {
        // ImageMagick 7.1.2-35 Q16-HDRI preserves gray 100 at exactly 25700.
        it.each([
            ["25699", [0, 0, 0, 0, 100, 101, 254, 255]],
            ["25700", [0, 0, 0, 0, 100, 101, 254, 255]],
            ["25701", [0, 0, 0, 0, 0, 101, 254, 255]],
        ] as const)(`sync: black threshold %s preserves the strict cutoff with ${channels.length ? "RGB" : "implicit"} channels`, async (threshold, expected) => {
            const input = encodeImage({
                width: 8, height: 1,
                data: Uint8Array.from([0, 1, 50, 99, 100, 101, 254, 255].flatMap(value => [value, value, value, 255])),
                format: "png", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false,
            }, { format: "png" }).data;

            const files = new Map([["/in.png", input]]);
            const argv = ["/in.png", ...channels, "-black-threshold", threshold, "PNG32:/out.png"];
            {
                const result = runConvertCliSync(argv, files);
                expect(result).toMatchObject({ exitCode: 0, stderr: "" });
            }
            const output = files.get("/out.png")!;
            expect([...decodeImage(output).data]).toEqual(expected.flatMap(value => [value, value, value, 255]));
        });
    }
