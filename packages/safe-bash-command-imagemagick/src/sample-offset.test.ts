import { expect, it } from "vitest";
import sharp, { decodeImage, encodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it.each([
        ["75+25", "010101040404111111141414"],
        ["75-25", "010101040404111111141414"],
        ["75+25+10", "010101040404111111141414"],
        ["0", "010101040404111111141414"],
        ["75", "1313131717172b2b2b2f2f2f"],
        ["75x25+10", "0303030707071b1b1b1f1f1f"],
        ["75x+25", "1313131717172b2b2b2f2f2f"],
    ])(`sync matches native raw pixels for sample:offset=%s`, async (offset, expected) => {
        const input = Uint8Array.from(Array.from({ length: 48 }, (_, i) => [i + 1, i + 1, i + 1]).flat());
        const files = new Map([["in.rgb", input]]);

        const args = ["-size", "8x6", "-depth", "8", "rgb:in.rgb", "-define", `sample:offset=${offset}`, "-sample", "2x2!", "-depth", "8", "rgb:out"];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
        const output = files.get("out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
    it.each([
        ["25,75", "54545b5b6262ffff7e7e85858c8cffffa8a8afafb6b6ffffd2d2d9d9e0e0ffff"],
        ["25/75", "54545b5b6262ffff7e7e85858c8cffffa8a8afafb6b6ffffd2d2d9d9e0e0ffff"],
        ["0,100", "54545b5b6262ffff696970707777ffffa8a8afafb6b6ffffbdbdc4c4cbcbffff"],
        ["1/2", "000007070e0effff2a2a31313838ffff54545b5b6262ffff7e7e85858c8cffff"],
        ["25x75", "54545b5b6262ffff7e7e85858c8cffffa8a8afafb6b6ffffd2d2d9d9e0e0ffff"],
        ["(25x75)", "54545b5b6262ffff7e7e85858c8cffffa8a8afafb6b6ffffd2d2d9d9e0e0ffff"],
        ["(25)x(75)", "54545b5b6262ffff7e7e85858c8cffffa8a8afafb6b6ffffd2d2d9d9e0e0ffff"],
        ["(25),75", "54545b5b6262ffff7e7e85858c8cffffa8a8afafb6b6ffffd2d2d9d9e0e0ffff"],
        ["25/(75)", "54545b5b6262ffff7e7e85858c8cffffa8a8afafb6b6ffffd2d2d9d9e0e0ffff"],
        ["0x100", "54545b5b6262ffff696970707777ffffa8a8afafb6b6ffffbdbdc4c4cbcbffff"],
        ["1x2", "000007070e0effff2a2a31313838ffff54545b5b6262ffff7e7e85858c8cffff"],
    ])(`sync matches native PNG64 pixels for sample:offset=%s`, async (offset, expected) => {
        const input = new Uint8Array([...new TextEncoder().encode("P6\n4 3\n255\n"), ...Array.from({ length: 36 }, (_, i) => i * 7)]);
        const files = new Map([["in.ppm", input], ["out", new TextEncoder().encode("KEEP")]]);

        const args = ["in.ppm", "-define", `sample:offset=${offset}`, "-sample", "2x2!", "PNG64:out"];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
        const output = decodeImage(files.get("out")!);
        expect([output.width, output.height]).toEqual([2, 2]);
        expect(output.data16).toBeDefined();
        expect(Array.from(output.data16!, value => value.toString(16).padStart(4, "0")).join("")).toBe(expected);
    });

// Pixel selections verified with native ImageMagick 7 Q16-HDRI.
for (const highDepth of [false, true])

    it.each([
        [6, 4, [], [10, 30, 50, 130, 150, 170]],
        [6, 4, ["-define", "sample:offset=0x100"], [70, 80, 100, 190, 200, 220]],
        [6, 4, ["-define", "sample:offset=100x0"], [20, 40, 60, 80, 100, 120]],
        [6, 4, ["-define", "sample:offset=25x75"], [70, 90, 110, 190, 210, 230]],
        [6, 4, ["-define", "sample:offset=x100"], [70, 80, 100, 190, 200, 220]],
        [6, 4, ["-define", "sample:offset=200x200"], [220, 240, 240, 220, 240, 240]],
        [6, 4, ["-define", "sample:offset=100"], [80, 100, 120, 200, 220, 240]],
        [6, 4, ["-define", "sample:offset=100x100", "+define", "sample:offset"], [10, 30, 50, 130, 150, 170]],
        [7, 5, ["-define", "sample:offset=0x0"], [1, 3, 5, 15, 17, 19]],
        [7, 5, ["-define", "sample:offset=100x100"], [17, 19, 21, 31, 33, 35]],
        [7, 5, ["-define", "sample:offset=50x50"], [9, 11, 13, 23, 25, 27]],
    ] as [number, number, string[], number[]][])(`sync, highDepth=${highDepth} samples %ix%i with %j`, async (width, height, defines, expected) => {
        const pixels = Array.from({ length: width * height }, (_, i) => (i + 1) * (width === 6 ? 10 : 1));
        let input = await sharp(Uint8Array.from(pixels.flatMap(v => [v, v, v])), { raw: { width, height, channels: 3 } }).png().toBuffer();
        if (highDepth) {
            input = encodeImage({ ...decodeImage(input), depth: "ushort", bitsPerSample: 16, data16: Uint16Array.from(pixels.flatMap(v => [v * 257 + 1, v * 257 + 1, v * 257 + 1, 65535])) }, { format: "png" }).data;
        }
        const files = new Map([["input.png", input]]);

        const args = ["input.png", "-repage", `${width * 2}x${height * 2}+0+0`, ...defines, "-sample", "3x2!", "out.png"];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
        const output = decodeImage(files.get("out.png")!);
        expect([output.width, output.height]).toEqual([3, 2]);
        expect([...output.data]).toEqual(expected.flatMap(v => [v, v, v, 255]));
        expect(output.virtualCanvas).toEqual({ width: 6, height: 4, x: 0, y: 0 });
        if (highDepth) expect([...output.data16!]).toEqual(expected.flatMap(v => [v * 257 + 1, v * 257 + 1, v * 257 + 1, 65535]));
    });
