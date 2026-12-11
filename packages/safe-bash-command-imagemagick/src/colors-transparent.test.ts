import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, +dither -colors N PNG32:out.png.
const clear = [0, 255, 0, 0, 255, 0, 0, 0, 0, 255, 0, 200, 10, 10, 10, 255, 255, 0, 0, 0];
const invisible = [255, 0, 0, 0, 0, 255, 0, 0, 0, 0, 255, 255];
const canonical = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255];

    it.each([
        { name: "two palette slots", source: clear, options: ["-colors", "2"], expected: [0, 0, 0, 0, 0, 0, 0, 0, 6, 118, 6, 228, 6, 118, 6, 228, 0, 0, 0, 0] },
        { name: "spare palette slots", source: invisible, options: ["-colors", "16"], expected: canonical },
        { name: "only transparent colors", source: invisible.slice(0, 8), options: ["-colors", "1"], expected: Array(8).fill(0) },
        { name: "transparent colors across chunks", source: Array(400).fill(invisible).flat(), options: ["-colors", "2"], expected: Array(400).fill(canonical).flat() },
        { name: "alpha disabled", source: clear, options: ["-alpha", "off", "-colors", "2"], expected: [0, 255, 0, 255, 173, 3, 3, 255, 0, 255, 0, 255, 173, 3, 3, 255, 173, 3, 3, 255] },
        { name: "no quantization", source: invisible, options: [], expected: invisible }
    ])(`groups fully transparent colors: $name (sync)`, async ({ source, options, expected }) => {
        const input = await sharp(Uint8Array.from(source), { raw: { width: source.length / 4, height: 1, channels: 4 } }).png().toBuffer();

        const files = new Map([["/in.png", input]]);

        const args = ["/in.png", "+dither", ...options, "PNG32:/out.png"];
        let stderr = "";
        const result = runConvertCliSync(args, files);
        stderr += result.stderr;
        expect(stderr).toBe("");
        expect(result.exitCode).toBe(0);
        const output = decodeImage(files.get("/out.png")!);
        expect([output.width, output.height]).toEqual([source.length / 4, 1]);
        expect([...output.data]).toEqual(expected);
    });
