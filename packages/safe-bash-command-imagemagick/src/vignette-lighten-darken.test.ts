import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, patterned PPM to raw row-major RGBA8.

    it.each([
        ["Lighten", "13660a0cf293a505ce6d76f61e9880f5e72611b43252478f29b7809dc2a3b715"],
        ["Darken", "a7060a8d9b0319bb03822af39856d6056b799064d3dbdc211d22842020f2af8f"],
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
