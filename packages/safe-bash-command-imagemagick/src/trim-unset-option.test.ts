import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        ["minimum", ["-define", "trim:minSize=6x4", "+set", "option:trim:minSize"], 1, "3x1+2+2;"],
        ["later input", ["-define", "trim:minSize=6x4", "+set", "option:trim:minSize", "/in.ppm"], 2, "3x1+2+2;"],
        ["edges", ["-define", "trim:edges=north,west", "+set", "option:trim:edges"], 1, "3x1+2+2;"],
        ["background", ["-define", "trim:percent-background=95", "-define", "trim:background-color=white", "+set", "option:trim:background-color"], 1, "3x1+2+2;"],
        ["percentage", ["-define", "trim:percent-background=95", "+set", "option:trim:percent-background"], 1, "3x1+2+2;"],
        ["set option", ["-set", "option:trim:minSize", "6x4", "+set", "option:trim:minSize"], 1, "3x1+2+2;"],
        ["define reset control", ["-define", "trim:minSize=6x4", "+define", "trim:minSize"], 1, "3x1+2+2;"],
        ["active option control", ["-define", "trim:minSize=6x4"], 1, "6x4+1+1;"],
        ["image property control", ["-define", "trim:minSize=6x4", "+set", "trim:minSize"], 1, "6x4+1+1;"],
    ] as const)(`clears trim options: %s (sync)`, async (_name, settings, count, geometry) => {
        const input = new Uint8Array([...new TextEncoder().encode("P6\n7 5\n255\n"),
            ...Array.from({ length: 35 }, (_, i) => Array(3).fill(i >= 16 && i <= 18 ? 255 : 0)).flat()]);
        const files = new Map([["/in.ppm", input]]);

        const args = ["/in.ppm", ...settings, "-trim", "-depth", "8", "-write", "gray:/pixels", "-format", "%wx%h%X%Y;", "info:/geometry"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const output = files.get("/geometry")!;
        const pixels = files.get("/pixels")!;
        expect(new TextDecoder().decode(output)).toBe(geometry.repeat(count));
        const expected = geometry.startsWith("3x1") ? [255, 255, 255] : Array.from({ length: 24 }, (_, i) => i >= 7 && i <= 9 ? 255 : 0);
        expect(Array.from(pixels)).toEqual(Array.from({ length: count }, () => expected).flat());
    });
