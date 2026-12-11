import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const input = Buffer.concat([
    Buffer.from("P6\n3 2\n255\n"),
    Uint8Array.from({ length: 18 }, (_, i) => (i * 13 + 7) % 256)
]);

// Complete RGBA8 rasters from ImageMagick 7.1.2-35 Q16-HDRI.

    for (const direction of ["-append", "+append"]) {
        it.each([
            { name: "default", options: [], padding: "ffffffff" },
            { name: "explicit", options: ["-background", "lime"], padding: "00ff00ff" },
            { name: "image property", options: ["-set", "background", "lime"], padding: "00ff00ff" },
            { name: "option property", options: ["-set", "option:background", "lime"], padding: "00ff00ff" }
        ])(`sync: ${direction} uses $name background without changing source pixels`, async ({ options, padding }) => {
            const files = new Map([["/in.ppm", input]]);

            const args = ["(", "/in.ppm", ")", "(", "/in.ppm", "-crop", "1x1+1+0", "+repage", ")",
                ...options, direction, "-depth", "8", "rgba:/pixels"];

            const result = runMagickCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            expect(result.stdout).toBe("");
            const output = files.get("/pixels")!;
            expect(Buffer.from(output).toString("hex")).toBe(direction === "-append"
                ? `071421ff2e3b48ff55626fff7c8996ffa3b0bdffcad7e4ff2e3b48ff${padding}${padding}`
                : `071421ff2e3b48ff55626fff2e3b48ff7c8996ffa3b0bdffcad7e4ff${padding}`);
        });
    }
