import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

    it.each(["(0x1+1+1)", "0x1+1+1#", "0x1+1+1@", "0x1+1+1,2", "0x1+1+1", "0x1+1+1!"])(
        `preserves vignette insets for %s (sync)`, async geometry => {
            const sentinel = new TextEncoder().encode("KEEP");
            const files = new Map([["/out", sentinel]]);

            const argv = ["-size", "6x4", "xc:#3876b4", "xc:#3876b4", "-background", "#d29153",
                "-vignette", geometry, "+append", "-depth", "8", "rgba:/out"];

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stderr).toBe("");
            const output = files.get("/out")!;
            expect(output).toHaveLength(12 * 4 * 4);
            // ImageMagick 7.1.2-35 Q16-HDRI: complete row-major RGBA8 output.
            expect(createHash("sha256").update(output).digest("hex"))
                .toBe("476030178dcacd8c56c219f32e0a51180983b832ed6e2a9e76d1bb17191e1ac3");
        }
    );
