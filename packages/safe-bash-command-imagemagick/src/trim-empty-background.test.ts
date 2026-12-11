import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each([
        { background: ["-background", "red"], alpha: ["-alpha", "opaque"], pixel: [255, 0, 0, 255] },
        { background: ["-background", "red"], alpha: [], pixel: [255, 0, 0, 0] },
        { background: ["-set", "background", "red"], alpha: [], pixel: [255, 0, 0, 0] },
        { background: ["-set", "background", "red"], alpha: ["-alpha", "off"], pixel: [255, 0, 0, 255] },
        { background: ["-set", "option:background", "red"], alpha: [], pixel: [255, 0, 0, 0] },
        { background: ["-background", "blue", "-set", "background", "red"], alpha: [], pixel: [0, 0, 255, 0] },
        { background: ["-set", "background", "blue", "-background", "red"], alpha: [], pixel: [255, 0, 0, 0] },
        { background: [], alpha: ["-alpha", "opaque"], pixel: [255, 255, 255, 255] },
    ])(`sync: uses the empty trim background ($background, $alpha)`, async ({ background, alpha, pixel }) => {
        const keep = new TextEncoder().encode("KEEP");
        const files = new Map([["/out", keep]]);

        const argv = ["-size", "6x5", "xc:white", ...background, "-trim", ...alpha, "-depth", "8", "rgba:/out"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(files.get("/out")).toEqual(new Uint8Array(pixel));
    });

// Native ImageMagick 7.1.2-35 Q16-HDRI values, including non-byte-aligned RGB.

    it.each([
        { background: "#123456789abc", depth: "16", alpha: [], hex: "123456789abc0000" },
        { background: "gray(50%)", depth: "16", alpha: [], hex: "8000800080000000" },
        { background: "gray(50%)", depth: "8", alpha: ["-alpha", "opaque"], hex: "808080ff" },
        { background: "#123456", depth: "16", alpha: [], hex: "1212343456560000" },
    ])(`sync: retains $background at depth $depth ($alpha)`, async ({ background, depth, alpha, hex }) => {
        const files = new Map<string, Uint8Array>();

        const argv = ["-size", "3x2", "xc:#123456", "-colorspace", "sRGB", "-background", background,
            "-trim", ...alpha, "-depth", depth, "-endian", "MSB", "rgba:/out"];

        let stderr = "";
        const result = runMagickCliSync(argv, files);
        if (typeof result.stderr === "string") stderr = result.stderr;
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("magick: geometry does not contain image '#123456'\n");
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(hex);
    });
