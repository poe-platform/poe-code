import { expect, it } from "vitest";

import { createCommandArguments } from "safe-bash-contracts/command";
import { runMagickCliSync } from "./index.js";

// Native ImageMagick rounds pixel bounds before fitting the source aspect ratio.

    for (const operation of ["-sample", "-resize", "-scale", "-thumbnail", "-adaptive-resize"]) {
        it.each([
            ["2.5x1.5", "3x2"], ["2.4x1.4", "1x1"], ["2x1", "1x1"],
            ["2.5x1.5!", "3x2"], ["2.5", "3x2"], ["x1.5", "3x2"],
            ["2.5x1.5^", "3x2"], ["2.4x1.4^", "2x1"],
            ["7.4x5.4<", "7x5"], ["7.5x5.5>", "7x5"],
            ["25.5%", "2x1"], ["2.5@", "2x1"],
        ])(`${operation} %s (sync)`, async (geometry, shape) => {
            const input = Uint8Array.from([
                ...new TextEncoder().encode("P5\n7 5\n255\n"),
                ...Array.from({ length: 35 }, (_, i) => i + 1),
            ]);
            const files = new Map([["/in.pgm", input]]);

            const argumentValues = createCommandArguments([
                "/in.pgm", "-repage", "13x9+3-2", operation, geometry,
                "-write", "gray:/pixels", "-format", "%wx%h", "info:",
            ]);

            const result = runMagickCliSync(argumentValues.args, files);
            expect(result.exitCode, result.stderr).toBe(0);
            expect(result.stderr).toBe("");
            expect(result.stdout).toBe(shape);
            if (operation === "-sample" && geometry === "2.5x1.5") {
                const pixels = files.get("/pixels")!;
                expect(Array.from(pixels)).toEqual([9, 11, 13, 23, 25, 27]);
            }
        });
    }
