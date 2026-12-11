import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

    it.each([
        { percent: "100", background: false, trim: false, output: "0x3+4+0|4,0 4,3" },
        { percent: "50", background: false, trim: false, output: "0x3+4+0|4,0 4,3" },
        { percent: undefined, background: false, trim: false, output: "0x0+4+3|4,3 4,3" },
        { percent: "100", background: true, trim: false, output: "4x3+0+0|0,0 4,3" },
        { percent: "50", background: true, trim: false, output: "4x3+0+0|0,0 4,3" },
        { percent: "100", background: false, trim: true, output: "1x1|4x3-1-1" },
        { percent: "50", background: false, trim: true, output: "1x1|4x3-1-1" },
    ])(`sync preserves empty percentage bounds (percent=$percent, background=$background, trim=$trim)`, async ({ percent, background, trim, output }) => {
        const files = new Map<string, Uint8Array>();

        const args = ["-size", "4x3", "xc:white",
            ...(percent === undefined ? [] : ["-define", `trim:percent-background=${percent}`]),
            ...(background ? ["-define", "trim:background-color=red"] : []),
            ...(trim ? ["-trim", "-write", "PNG32:/pixel.png"] : []),
            "-format", trim ? "%wx%h|%g" : "%@|%[bounding-box]", "info:"];

        const result = runMagickCliSync(args, files);
        expect(result).toEqual({
            exitCode: 0, stdout: output,
            stderr: background ? "" : trim ? "magick: geometry does not contain image 'white'\n" : "magick: geometry does not contain image\n"
        });
        if (trim) {
            const pixel = decodeImage(files.get("/pixel.png")!);
            expect([pixel.width, pixel.height, ...pixel.data]).toEqual([1, 1, 255, 255, 255, 0]);
        }
    });
