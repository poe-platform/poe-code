import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

    it.each(["bogus", "80foo", "0xcccc", "", "80foo%", "NaN", "Infinity", "0b0", "0o0"])(
        `sync: rejects invalid sepia threshold %j without replacing output`, async threshold => {
            const input = await sharp(Uint8Array.from([
                220, 40, 70, 255, 40, 200, 100, 128, 25, 100, 220, 0, 66, 85, 190, 255,
            ]), { raw: { width: 4, height: 1, channels: 4 } }).png().toBuffer();
            const files = new Map([["/in.png", input], ["/out.png", input]]);

            const argv = ["/in.png", "-sepia-tone", threshold, "PNG32:/out.png"];

            const result = runConvertCliSync(argv, files);
            expect.soft(result.exitCode).toBe(1);
            expect.soft(result.stderr).toContain("invalid argument '-sepia-tone'");
            expect(files.get("/out.png")).toEqual(input);
        }
    );

    it.each([
        ["80%", [57, 29, 24, 255]],
        ["52428", [57, 29, 24, 255]],
        ["5.24288e4", [57, 29, 24, 255]],
        ["80%%", [57, 29, 24, 255]],
        ["0", [255, 255, 18, 255]],
        ["x10", [255, 255, 18, 255]],
        ["x32768", [255, 255, 18, 255]],
        ["/2", [255, 255, 18, 255]],
        ["!", [255, 255, 18, 255]],
        ["0x0", [255, 255, 18, 255]],
        ["80x20", [255, 255, 18, 255]],
    ] as const)(`sync: accepts valid sepia threshold %s`, async (threshold, expected) => {
        const input = await sharp({ create: { width: 1, height: 1, channels: 3, background: "blue" } }).png().toBuffer();
        const files = new Map([["/in.png", input]]);

        const argv = ["/in.png", "-sepia-tone", threshold, "PNG32:/out.png"];
        const result = runConvertCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        const output = files.get("/out.png")!;
        // Native ImageMagick 7.1.2-35 Q16-HDRI reference.
        expect(Array.from(decodeImage(output).data)).toEqual(expected);
    });
