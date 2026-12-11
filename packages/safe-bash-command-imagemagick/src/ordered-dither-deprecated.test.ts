import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: +ordered-dither is deprecated; the minus form still dithers.
const input = Buffer.concat([Buffer.from("P6\n2 1\n255\n"), Buffer.from("0a141e5a6e82", "hex")]);

    it.each([
        { options: ["+ordered-dither", "o4x4"], position: 2 },
        { options: ["+ordered-dither"], position: 2 },
        { options: ["(", "-depth", "8", "+ordered-dither", "o4x4", ")"], position: 5 },
        { options: ["-ordered-dither", "o4x4"], position: 0 }
    ])(`sync: matches native ordered-dither status and output for $options`, async ({ options, position }) => {
        const files = new Map([["/in.ppm", input]]);

        const argv = ["/in.ppm", ...options, "-depth", "8", "rgb:-"];

        const result = runMagickCliSync(argv, files);
        expect.soft(result.exitCode).toBe(position ? 1 : 0);
        expect.soft(result.stderr).toBe(position
            ? `magick: option deprecated, unable to execute '+ordered-dither' at CLI arg ${position}\n` : "");
        expect("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array
            ? Buffer.from(result.stdoutBytes).toString("hex") : result.stdout)
            .toBe(position ? "" : "00ffff000000");
    });
