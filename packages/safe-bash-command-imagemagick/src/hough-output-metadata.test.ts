import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: the rendered line image has fresh metadata.

    it.each([
        { palette: false, background: "black", accumulator: false },
        { palette: true, background: "black", accumulator: false },
        { palette: true, background: "none", accumulator: false },
        { palette: true, background: "black", accumulator: true },
    ])(`sync: Hough properties palette=$palette background=$background accumulator=$accumulator`, async ({ palette, background, accumulator }) => {
        const header = new TextEncoder().encode("P6\n9 7\n255\n");
        const input = new Uint8Array(header.length + 9 * 7 * 3);
        input.set(header);
        input.fill(255, header.length + 3 * 9 * 3, header.length + 4 * 9 * 3);
        const files = new Map([["/line.ppm", input]]);

        const argv = ["/line.ppm", ...(palette ? ["-type", "Palette"] : []), "-background", background,
            ...(accumulator ? ["-define", "hough-lines:accumulator=true"] : []), "-hough-lines", "3x3+50",
            ...(accumulator ? ["-delete", "1"] : []), "-format", "%m|%r|%z", "info:"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("|DirectClass sRGB Alpha|16");
    });
