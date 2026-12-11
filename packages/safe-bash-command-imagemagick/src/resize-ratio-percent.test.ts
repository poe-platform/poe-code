import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Dimensions and failures verified with ImageMagick 7.1.2-35 Q16-HDRI.

    for (const option of ["-sample", "-resize", "-scale", "-thumbnail", "-adaptive-resize"]) {
        it.each([
            { size: "200x100", geometry: "100:100%", expected: "1x1" },
            { size: "200x100", geometry: "2:1%", expected: "2x1" },
            { size: "101x149", geometry: "3:2%", expected: "2x1" },
            { size: "100x200", geometry: "1:2%", expected: "1x2" },
            { size: "7x5", geometry: "3:2%", expected: undefined },
            { size: "20x200", geometry: "1:1%", expected: undefined },
            { size: "500x100", geometry: "1:5%", expected: undefined },
            { size: "200x100", geometry: "100:100", expected: "100x100" },
        ])(`sync: ${option} $geometry on $size`, async ({ size, geometry, expected }) => {
            const original = new TextEncoder().encode("KEEP");
            const files = new Map([["/out", original]]);

            const args = ["-size", size, "xc:#ff0000", option, geometry, "-format", "%wx%h", "info:/out"];
            const stderr = "";
            const result = runMagickCliSync(args, files);
            const diagnostic = typeof result.stderr === "string" ? result.stderr : stderr;
            expect(result.exitCode, diagnostic).toBe(expected === undefined ? 1 : 0);
            const output = files.get("/out")!;
            expect(new TextDecoder().decode(output)).toBe(expected ?? "KEEP");
            if (expected === undefined) expect(diagnostic).toContain("negative or zero image size");
        });
    }
