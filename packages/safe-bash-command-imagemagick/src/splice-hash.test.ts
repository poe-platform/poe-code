import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI results for these exact PPM bytes.
const input = Buffer.concat([Buffer.from("P6\n4 3\n255\n"), Buffer.from(Array.from({ length: 36 }, (_, i) => (i * 53 + 9) % 256))]);

    it.each([
        ["-splice", "2x1+1+1#", 72, "bd725b47abbc653a2b991e18a4d098a48eb4111bd5cff852b9a87e706022c6cc"],
        ["-splice", "2x1+1+1", 72, "bd725b47abbc653a2b991e18a4d098a48eb4111bd5cff852b9a87e706022c6cc"],
        ["-chop", "2x1+1+1#", 12, "8a52ad25238e7b7d6ecb1908d2103cf98c3ab238674649aa4431040bfc79a075"],
    ] as const)(`preserves native dimensions and offsets for %s %s (sync)`, async (operation, geometry, length, hash) => {
        const files = new Map([["in.ppm", input], ["out", Buffer.from("KEEP")]]);

        const args = ["in.ppm", operation, geometry, "-depth", "8", "rgb:out"];

        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe("");
        const output = files.get("out")!;
        expect(output).toHaveLength(length);
        expect(createHash("sha256").update(output).digest("hex")).toBe(hash);
    });
