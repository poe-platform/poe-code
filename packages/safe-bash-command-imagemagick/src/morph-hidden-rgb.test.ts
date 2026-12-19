import { decodeImage } from "@poe-code/image-ast";
import { expect, it } from "vitest";

import { runConvertCli } from "./index.js";

// Independently encoded RGBA PNGs: no image operation under test builds the inputs.
const fixtures = {
    hidden: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMI0DjBAAADTQFBS0bytwAAAABJRU5ErkJggg==",
    near: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGMI0DjBCAADTgFCPFqfOQAAAABJRU5ErkJggg==",
    black: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=",
    large: "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4nGPQSLnTAMIMMAYAQbIHoTXhkyEAAAAASUVORK5CYII=",
    same: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPQSLnTAAAECQHpK1Tj8AAAAABJRU5ErkJggg==",
};
// ImageMagick 7.1.2-37 Q16-HDRI: UndefinedFilter clones each unchanged-size
// source independently. Explicit filters still associate colors with alpha.
it.each([
    { name: "default", first: "hidden", second: "large", pixels: [[67, 60, 207, 43], [27, 67, 147, 85]], sizes: [1, 2] },
    { name: "reversed", first: "large", second: "hidden", pixels: [[27, 67, 147, 85], [67, 60, 207, 43]], sizes: [2, 1] },
    { name: "nonzero alpha", first: "near", second: "large", pixels: [[67, 60, 207, 43], [53, 80, 213, 86]], sizes: [1, 2] },
    { name: "zero hidden RGB", first: "black", second: "large", pixels: [[13, 33, 73, 43], [27, 67, 147, 85]], sizes: [1, 2] },
    { name: "equal dimensions", first: "hidden", second: "same", pixels: [[67, 60, 207, 43], [53, 80, 213, 85]], sizes: [1, 1] },
    { name: "Point", first: "hidden", second: "large", filter: "Point", pixels: [[13, 33, 73, 43], [27, 67, 147, 85]], sizes: [1, 2] },
    { name: "Mitchell", first: "hidden", second: "large", filter: "Mitchell", pixels: [[13, 33, 73, 43], [27, 67, 147, 85]], sizes: [1, 2] },
    { name: "Gaussian", first: "hidden", second: "large", filter: "Gaussian", pixels: [[13, 33, 73, 43], [27, 67, 147, 85]], sizes: [1, 2] },
    { name: "one intermediate", first: "hidden", second: "large", pixels: [[20, 50, 110, 64]], sizes: [2] },
] as const)("preserves morph source samples: $name", async ({ first, second, pixels, sizes, ...options }) => {
    const a = Buffer.from(fixtures[first], "base64"), b = Buffer.from(fixtures[second], "base64");
    const files = new Map([["/a.png", a], ["/b.png", b]]);
    const result = await runConvertCli([
        "/a.png", "/b.png", ...("filter" in options ? ["-filter", options.filter] : []),
        "-morph", String(pixels.length), "PNG32:/out-%d.png",
    ], files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const frames = [decodeImage(a), ...pixels.map((pixel, i) => ({
        width: sizes[i]!, height: sizes[i]!, data: Array.from({ length: sizes[i]! ** 2 }, () => pixel).flat(),
    })), decodeImage(b)];
    expect([...files.keys()].sort()).toEqual(["/a.png", "/b.png", ...frames.map((_, i) => `/out-${i}.png`)]);
    for (const [i, expected] of frames.entries()) {
        const actual = decodeImage(files.get(`/out-${i}.png`)!);
        expect([actual.width, actual.height]).toEqual([expected.width, expected.height]);
        expect([...actual.data]).toEqual([...expected.data]);
    }
});
