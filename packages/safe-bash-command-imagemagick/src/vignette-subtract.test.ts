import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, patterned PPM to raw row-major RGBA8.

    it.each([
        ["MinusSrc", "aee6e9a414da819d02678ff412e83ff7549440fe5d341ac69687b667d5c0ba83"],
        ["MinusDst", "7b1bc71ad2ce125e77f0848119c29ec93499c9ef2bc33f34ddc11d812144cce8"],
        ["Minus", "7b1bc71ad2ce125e77f0848119c29ec93499c9ef2bc33f34ddc11d812144cce8"],
        ["Over", "9172bf73a4d2fe86704edef1c763740753681ae64c69669609b58efb83239d8e"],
        ["", "9172bf73a4d2fe86704edef1c763740753681ae64c69669609b58efb83239d8e"],
    ])(`matches native patterned vignette compose=%s (sync)`, async (compose, digest) => {
        const input = new Uint8Array([...new TextEncoder().encode("P6\n8 6\n255\n"),
            ...Uint8Array.from({ length: 144 }, (_, i) => (i * 37 + 19) % 256)]);
        const files = new Map([["/im.ppm", input], ["/out", new TextEncoder().encode("KEEP")]]);

        const args = ["/im.ppm", "-background", "#5080a0", ...(compose ? ["-compose", compose] : []),
            "-vignette", "0x1+1+1", "-depth", "8", "rgba:/out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode, result.stderr).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("");
        const output = files.get("/out")!;
        expect(output).toHaveLength(192);
        expect(createHash("sha256").update(output).digest("hex")).toBe(digest);
    });
