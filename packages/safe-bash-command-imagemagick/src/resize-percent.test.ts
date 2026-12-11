import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    for (const option of ["-sample", "-resize", "-scale", "-thumbnail"]) {
        it.each(["x50%", "50x%", "50%", "100x50%"])(`sync ${option} resolves percentage %s`, async geometry => {
            const pixels = Array.from({ length: 24 }, (_, i) => (i + 1) * 10);
            const input = await sharp(Uint8Array.from(pixels.flatMap(v => [v, v, v])), { raw: { width: 6, height: 4, channels: 3 } }).png().toBuffer();
            const files = new Map([["input.png", input]]);

            const args = ["input.png", option, geometry, "out.png"];
            const stderr = "";
            const result = runConvertCliSync(args, files);
            expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
            const output = decodeImage(files.get("out.png")!);
            const width = geometry === "x50%" || geometry === "100x50%" ? 6 : 3;
            expect([output.width, output.height]).toEqual([width, 2]);
            const reference = new Map([["input.png", input]]);
            expect(runConvertCliSync(["input.png", option, `${width}x2!`, "reference.png"], reference).exitCode).toBe(0);
            expect([...output.data]).toEqual([...decodeImage(reference.get("reference.png")!).data]);
            // Native ImageMagick 7 samples the first and third rows, retaining every column for x50%.
            if (option === "-sample") {
                const gray = width === 6 ? [10, 20, 30, 40, 50, 60, 130, 140, 150, 160, 170, 180] : [10, 30, 50, 130, 150, 170];
                expect([...output.data]).toEqual(gray.flatMap(v => [v, v, v, 255]));
            }
        });
    }
