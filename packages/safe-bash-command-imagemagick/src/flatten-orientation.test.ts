import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    for (const operation of [["-flatten"], ["-layers", "flatten"]]) {
        it.each([undefined, 1, 2, 3, 4, 5, 6, 7, 8])(`sync ${operation.join(" ")} preserves input orientation %s without rotating pixels`, async orientation => {
            const pixels = Uint8Array.from([10, 50, 100, 150, 200, 245].flatMap(value => [value, value, value]));
            const source = sharp(pixels, { raw: { width: 3, height: 2, channels: 3 } });
            const bytes = await (orientation === undefined ? source : source.withMetadata({ orientation })).jpeg({ quality: 100 }).toBuffer();
            const input = decodeImage(bytes);
            expect(input.orientation).toBe(orientation);

            const files = new Map([["in.jpg", bytes]]);

            const args = ["in.jpg", "-background", "black", ...operation, "out.png"];
            const result = runConvertCliSync(args, files);
            expect(result.exitCode).toBe(0);
            const output = decodeImage(files.get("out.png")!);
            expect([output.width, output.height]).toEqual([3, 2]);
            expect(output.data).toEqual(input.data);
            expect(output.orientation).toBe(orientation);
        });
    }
