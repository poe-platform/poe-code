import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: a leading signed number is an offset, not a band width.

    for (const format of ["rgb", "info"] as const) {
        it.each([
            ["-1", "52fdc66cf0a4c6a8292b20b96d14ac52e7454c9e79333e1a0781cd3114274e69"],
            ["+1", "7dc6b33919b725155ce2e5a4aaa836fb1d745ea7a2b189aeb012fceb01c04320"],
        ])(`uses page dimensions for a leading splice offset: %s (sync, ${format})`, async (offset, hash) => {
            const outputs: Uint8Array[] = [];
            for (const geometry of [`${offset}x1`, `4x3${offset}+0`]) {
                const input = Buffer.concat([Buffer.from("P6\n6 5\n255\n"), Uint8Array.from({ length: 90 }, (_, i) => i)]);
                const files = new Map<string, Uint8Array>([["/in.ppm", input]]);

                const argv = ["/in.ppm", "-background", "red", "-repage", "4x3+1+1", "-gravity", "Center",
                    "-splice", geometry, "-depth", "8", "-format", "%wx%h %g", `${format}:${"/out"}`];

                const result = runMagickCliSync(argv, files);
                expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({ exitCode: 0, stderr: "" });
                outputs.push(files.get("/out")!);
            }
            expect(outputs[0]).toEqual(outputs[1]);
            if (format === "info") {
                expect(new TextDecoder().decode(outputs[0])).toBe("10x8 7x5+2+2");
            } else {
                expect(outputs[0]).toHaveLength(240);
                expect(createHash("sha256").update(outputs[0]!).digest("hex")).toBe(hash);
            }
        });
    }
