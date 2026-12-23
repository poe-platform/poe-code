import { decodeImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";

// Authored 7x5 PNGs, index (x+y) % palette.length. Entries 0 and 2 have
// duplicate RGB; the shortened tRNS leaves entries 2 and 3 opaque.
const palette = [[23, 37, 61, 0], [74, 118, 94, 64], [23, 37, 61, 255], [155, 211, 73, 255]];
const inputs = [
    { name: "indexed 1-bit", colors: 2, indexed: true, png: "iVBORw0KGgoAAAANSUhEUgAAAAcAAAAFAQMAAACzVGSbAAAABlBMVEUXJT1Kdl44b6FxAAAAAnRSTlMAQABPjKgAAAAOSURBVHicYwhhWMUAxgALmgJRNkFKJAAAAABJRU5ErkJggg==" },
    { name: "indexed 2-bit", colors: 4, indexed: true, png: "iVBORw0KGgoAAAANSUhEUgAAAAcAAAAFAgMAAAD09B5LAAAADFBMVEUXJT1Kdl4XJT2b00k0JhBOAAAAAnRSTlMAQABPjKgAAAAXSURBVHicY5CWYMjJYdi4geHYEQZpCQAdMQQqo+dKSgAAAABJRU5ErkJggg==" },
    { name: "indexed 4-bit", colors: 4, indexed: true, png: "iVBORw0KGgoAAAANSUhEUgAAAAcAAAAFBAMAAAB7tOvrAAAADFBMVEUXJT1Kdl4XJT2b00k0JhBOAAAAAnRSTlMAQABPjKgAAAAdSURBVHicY2BUZlRgEDIQMmBQZlRmYAAyBBhAYgAXDgHYS+vMtwAAAABJRU5ErkJggg==" },
    { name: "indexed 8-bit", colors: 4, indexed: true, png: "iVBORw0KGgoAAAANSUhEUgAAAAcAAAAFCAMAAAC+RAbqAAAADFBMVEUXJT1Kdl4XJT2b00k0JhBOAAAAAnRSTlMAQABPjKgAAAAaSURBVHicY2BgZGIGYijFzAClGCAUIwNUAgAEMAA0/Ja/VAAAAABJRU5ErkJggg==" },
    { name: "direct RGBA", colors: 2, indexed: false, png: "iVBORw0KGgoAAAANSUhEUgAAAAcAAAAFCAYAAACJmvbYAAAAGklEQVR4nGMQV7Vl8CqLc8BG45QA0Qy00QkAAlgfwWjduygAAAAASUVORK5CYII=" },
];

// ImageMagick 7.1.2-35 Q16-HDRI copies full palette samples for Point,
// but clears fully transparent RGB in direct-color images. Sample copies both.
for (const mode of ["Map", "retained"] as const)
for (const operation of [
    { name: "baseline", args: [], width: 7, height: 5, resize: false, crop: false, opaque: false },
    { name: "Point unchanged size", args: ["-filter", "Point", "-resize", "7x5!"], width: 7, height: 5, resize: true, crop: false, opaque: false },
    { name: "Point enlarge", args: ["-filter", "Point", "-resize", "14x10!"], width: 14, height: 10, resize: true, crop: false, opaque: false },
    { name: "Point shrink", args: ["-filter", "Point", "-resize", "4x3!"], width: 4, height: 3, resize: true, crop: false, opaque: false },
    { name: "Point then alpha off", args: ["-filter", "Point", "-resize", "14x10!", "-alpha", "off"], width: 14, height: 10, resize: true, crop: false, opaque: true },
    { name: "sample", args: ["-sample", "14x10!"], width: 14, height: 10, resize: false, crop: false, opaque: false },
    { name: "crop and flop", args: ["-crop", "5x3+1+1", "-flop"], width: 5, height: 3, resize: false, crop: true, opaque: false },
    { name: "crop and flop then Point", args: ["-crop", "5x3+1+1", "-flop", "-filter", "Point", "-resize", "8x4!"], width: 8, height: 4, resize: true, crop: true, opaque: false },
]) {
    it.each(inputs)(`${mode}: ${operation.name} preserves native $name RGBA`, async ({ png, colors, indexed }) => {
        const { width, height, crop, resize, opaque } = operation;
        const input = Buffer.from(png, "base64");
        const files = new Map<string, Uint8Array>([["/in.png", input]]);
        const args = ["/in.png", ...operation.args, "-depth", "8", "-define", "png:color-type=6", "/out.png"];
        let output: Uint8Array;
        if (mode === "Map") {
            expect(await runConvertCli(args, files)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
            output = files.get("/out.png")!;
        } else {
            const filesystem = createMemoryFuseFileSystem();
            onTestFinished(() => filesystem.destroy());
            await writeFuseFile(filesystem, "/in.png", input);
            expect(await runMagickCli(args, { filesystem, cwd: "/" })).toEqual({ exitCode: 0, stdout: "", stderr: "" });
            output = await readFuseFile(filesystem, "/out.png");
        }
        const decoded = decodeImage(output);
        expect([decoded.width, decoded.height]).toEqual([width, height]);
        const expected = Array.from({ length: width * height }, (_, i) => {
            const x = Math.floor((i % width + 0.5) * (crop ? 5 : 7) / width);
            const y = Math.floor((Math.floor(i / width) + 0.5) * (crop ? 3 : 5) / height);
            const pixel = palette[(crop ? 6 - x + y : x + y) % colors]!;
            const rgb = !indexed && resize && pixel[3] === 0 ? [0, 0, 0] : pixel.slice(0, 3);
            return [...rgb, opaque ? 255 : pixel[3]];
        }).flat();
        expect(Array.from(decoded.data)).toEqual(expected);
    });
}
