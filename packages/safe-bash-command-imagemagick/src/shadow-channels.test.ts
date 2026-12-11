import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, raw RGBA8.

    it.each([
        { options: ["-channel", "RGB"], pixel: "d0402000" },
        { options: ["-channel", "R"], pixel: "d0402000" },
        { options: [], pixel: "d0402066" },
        { options: ["-channel", "A"], pixel: "d0402066" },
    ])(`honors shadow channels $options (sync)`, async ({ options, pixel }) => {
        const sentinel = new TextEncoder().encode("KEEP");
        const files = new Map([["/out", sentinel]]);

        const args = ["-size", "3x2", "xc:#5080c080", ...options, "-background", "#d04020",
            "-shadow", "80x0+1+2", "-depth", "8", "rgba:/out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode, String(result.stderr)).toBe(0);
        const data = files.get("/out")!;
        expect(Buffer.from(data).toString("hex")).toBe(pixel.repeat(6));
    });
