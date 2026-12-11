import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it.each(["+2+1", "+0+0"])(`uses each source's dimensions for offset-only frames, sync: %s`, async geometry => {
        const files = new Map<string, Uint8Array>();

        for (const [width, height] of [[10, 8], [7, 5]] as const) {
            const data = Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 255 : Math.floor(i / 4) + 1);
            const input = encodeImage({ width, height, data, format: "png", depth: "uchar", density: 72, channels: 4, space: "srgb", hasAlpha: false }, { format: "png" }).data;
            files.set(`${width}.png`, input);

        }
        const args = ["10.png", "7.png", "-mattecolor", "red", "-frame", geometry, "out-%d.png"];
        {
            const result = runConvertCliSync(args, files);
            expect(result.exitCode, result.stderr).toBe(0);
        }
        for (const [index, [width, height]] of ([[10, 8], [7, 5]] as const).entries()) {
            const output = files.get(`out-${index}.png`)!;
            const actual = decodeImage(output);
            expect([actual.width, actual.height]).toEqual([width * 3, height * 3]);
            const reference = runConvertCliSync([`${width}.png`, "-mattecolor", "red", "-frame", `${width}x${height}${geometry}`, "png:-"], files);
            expect(reference.exitCode, reference.stderr).toBe(0);
            expect(actual.data).toEqual(decodeImage(reference.stdoutBytes!).data);

        }
    });
