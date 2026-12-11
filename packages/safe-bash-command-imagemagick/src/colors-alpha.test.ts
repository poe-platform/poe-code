import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

const partial = [255, 0, 0, 64, 0, 0, 255, 192];

    it.each([
        { name: "partial alpha", source: partial, colors: 1, expected: [64, 0, 191, 128, 64, 0, 191, 128] },
        { name: "opaque control", source: [255, 0, 0, 255, 0, 0, 255, 255], colors: 1, expected: [128, 0, 128, 255, 128, 0, 128, 255] },
        { name: "unreduced palette", source: partial, colors: 2, expected: partial },
        { name: "repeated colors across chunks", source: Array(342).fill([...partial, 0, 0, 255, 192]).flat(), colors: 1, expected: Array(1026).fill([36, 0, 219, 149]).flat() }
    ])(`weights palette RGB by alpha: $name (sync)`, async ({ source, colors, expected }) => {
        // ImageMagick 7.1.2-35 Q16-HDRI: partial.png +dither -colors 1 PNG32:out.png.
        const input = await sharp(Uint8Array.from(source), { raw: { width: source.length / 4, height: 1, channels: 4 } }).png().toBuffer();

        const files = new Map([["/in.png", input]]);

        const args = ["/in.png", "+dither", "-colors", String(colors), "PNG32:/out.png"];
        let stderr = "";
        const result = runConvertCliSync(args, files);
        stderr += result.stderr;
        expect(stderr).toBe("");
        expect(result.exitCode).toBe(0);
        const output = decodeImage(files.get("/out.png")!);
        expect([output.width, output.height]).toEqual([source.length / 4, 1]);
        expect([...output.data]).toEqual(expected);
    });
