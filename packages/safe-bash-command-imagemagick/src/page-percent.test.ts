import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    for (const beforeInput of [false, true]) {
        it.each([
            ["25%", "25x25"],
            ["50%", "50x50"],
            ["100%", "100x100"],
            ["50x50%", "50x50"],
            ["8", "8x0"],
        ])(`sync, beforeInput=${beforeInput}: -page %s`, async (geometry, page) => {
            const input = Buffer.concat([Buffer.from("P5\n5 3\n255\n"), Buffer.from(Array.from({ length: 15 }, (_, i) => 17 + 13 * i))]);
            const files = new Map<string, Uint8Array>([["/in.pgm", input]]);

            const args = [...(beforeInput ? ["-page", geometry, "/in.pgm"] : ["/in.pgm", "-page", geometry]),
                "-format", "%wx%h:%Wx%H%X%Y", "info:"];

            const result = runMagickCliSync(args, files);
            expect({ ...result, stdout: result.stdout, stderr: result.stderr })
                .toEqual({ exitCode: 0, stdout: `5x3:${page}+0+0`, stderr: "" });
        });
    }
