import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI references, including alpha and sRGB controls.

    it.each([
        { color: "#20785020", space: "Gray", depth: "16", hex: "62c962c962c92020" },
        { color: "#20785020", space: "Gray", depth: "8", hex: "62626220" },
        { color: "#4080c080", space: "Gray", depth: "16", hex: "777a777a777a8080" },
        { color: "#20785020", space: "sRGB", depth: "16", hex: "2020787850502020" },
    ])(`matches native grayscale rounding via sync: $color $space $depth`, async ({ color, space, depth, hex }) => {

        const sentinel = new TextEncoder().encode("KEEP");

        const files = new Map([["/out", sentinel]]);
        const args = [`xc:${color}`, "-colorspace", space, "-depth", depth, "-endian", "MSB", "rgba:/out"];
        {
            const result = runConvertCliSync(args, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
        }
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(hex);
    });
