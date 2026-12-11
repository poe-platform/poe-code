import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        // Native ImageMagick 7.1.2-35 Q16-HDRI reference pixels.
        [5, "3x3!", "3x3", [8, 9, 10, 13, 14, 15, 18, 19, 20]],
        [5, "5x4!", "5x4", Array.from({ length: 20 }, (_, i) => i + 1)],
        [4, "3x3!", "3x3", [1, 3, 4, 7, 8, 10, 18, 14, 20]],
    ] as const)(`sync: uses %s channels for seams at %s`, async (channels, geometry, size, expected) => {
        const input = Buffer.concat([Buffer.from("P5\n5 4\n255\n"), Buffer.from(Array.from({ length: 20 }, (_, i) => i + 1))]);
        const files = new Map([["/grid.pgm", input]]);

        const args = ["/grid.pgm", "/grid.pgm", "/grid.pgm", "-size", "5x4", "xc:white", ...(channels === 5 ? ["/grid.pgm"] : []), "-combine",
            "-liquid-rescale", geometry,
            "-format", "%wx%h;", "-write", "info:", "-depth", "8", "gray:-"];

        const chunks: Uint8Array[] = [];
        const result = runMagickCliSync(args, files);
        expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
        const output = typeof result.stdout === "string"
            ? Buffer.concat([Buffer.from(result.stdout), Buffer.from("stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : [])])
            : Buffer.concat(chunks);
        expect(output).toEqual(Buffer.concat([Buffer.from(`${size};`), Buffer.from(expected)]));
    });
