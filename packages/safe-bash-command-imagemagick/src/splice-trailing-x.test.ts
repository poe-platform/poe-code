import { expect, it } from "vitest";
import { createHash } from "node:crypto";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: a trailing x field leaves the vertical offset at zero.

    for (const format of ["rgb", "info"] as const) {
        it.each(["1x1+1x2", "1x1+1x1+1", "1x1+1+0", "1x1+0x1", "1x1+1e+0X2"])(`preserves the splice rectangle before a trailing x: %s (sync, ${format})`, async geometry => {
            const input = Uint8Array.from([...new TextEncoder().encode("P6\n6 5\n255\n"),
                ...Array.from({ length: 90 }, (_, i) => i)]);
            const files = new Map([["/in.ppm", input]]);

            const argv = ["/in.ppm", "-background", "red", "-repage", "4x3+1+1", "-gravity", "Center",
                "-splice", geometry, "-depth", "8", "-format", "%wx%h %g", `${format}:/out`];

            const result = runMagickCliSync(argv, files);
            expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
            const output = files.get("/out")!;
            if (format === "info") {
                expect(new TextDecoder().decode(output)).toBe("7x6 5x4+1+1");
            } else {
                expect(output.length).toBe(126);
                expect(createHash("sha256").update(output).digest("hex")).toBe("35dda342544e40c0857415954bfe821969feb6d50f5c297851624aca226cfa7d");
            }
        });
    }
