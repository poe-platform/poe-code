import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI RGBA8 results.

    it.each([
        { color: "#9050c080", options: ["+dither", "-posterize", "3", "-cycle", "0"], expected: "8080ff80" },
        { color: "#9050c080", options: ["+dither", "-posterize", "3", "-cycle", "1"], expected: "8080ff80" },
        { color: "#9050c080", options: ["+dither", "-posterize", "3"], expected: "8080ff80" },
        { color: "#9050c080", options: ["-colors", "1", "-cycle", "1"], expected: "9050c080" },
        { color: "#9050c0", options: ["+dither", "-posterize", "3", "-cycle", "1"], expected: "8080ffff" }
    ])(`sync: $color $options`, async ({ color, options, expected }) => {
        const files = new Map<string, Uint8Array>();

        const args = ["-seed", "42", `xc:${color}`, ...options, "-depth", "8", "rgba:/out"];
        const stderr = "";
        const result = runConvertCliSync(args, files);
        expect(result.exitCode, typeof result.stderr === "string" ? result.stderr : stderr).toBe(0);
        const output = files.get("/out")!;
        expect(Buffer.from(output).toString("hex")).toBe(expected);
    });
