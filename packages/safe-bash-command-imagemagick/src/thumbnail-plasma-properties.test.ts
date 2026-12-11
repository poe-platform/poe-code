import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35: plasma thumbnail metadata is independent of random pixels.

    for (const repeat of [false, true]) {
        it.each([
            { input: "plasma:red-blue", uri: "./red" },
            { input: "plasma:fractal", uri: "./fractal" },
            { input: "plasma:", uri: "./white" },
        ])(`sync preserves thumbnail source properties for $input (repeat: ${repeat})`, async ({ input, uri }) => {
            const argv = ["-size", "8x6", input, "-thumbnail", "4x3", ...(repeat ? ["-thumbnail", "2x2"] : []),
                "-format", "%wx%h|%[Thumb::Image::Width]|%[Thumb::Image::Height]|%[Thumb::Document::Pages]|%[Thumb::URI]", "info:"];

            let stdout = "", stderr = "";
            {
                const result = runMagickCliSync(argv, new Map());
                expect(result.exitCode, result.stderr).toBe(0);
                stdout = result.stdout;
                stderr = result.stderr;
            }
            expect(stdout).toBe(`${repeat ? "2x2" : "4x3"}|8|6|1|${uri}`);
            expect(stderr).toBe("");
        });
    }
