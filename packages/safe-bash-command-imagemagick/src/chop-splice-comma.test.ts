import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI results for the PPM below.
const cases = [
    { operation: "-splice", length: 75, hash: "c6c38c7bd1edd359650855837658a8d69298439db892dc14389a74d2f6341f69" },
    { operation: "-chop", length: 9, hash: "59564cb00503f0e3404442f41265cfd04802eff32c7c89553fd2c65a6eae807c" },
];

    for (const geometry of ["1x2,3", "1x2"]) {
        it.each(cases)(`preserves both dimensions for $operation ${geometry} (sync)`, async ({ operation, length, hash }) => {
            const input = Uint8Array.from([
                ...new TextEncoder().encode("P6\n4 3\n255\n"),
                ...Array.from({ length: 36 }, (_, i) => (i * 53 + 9) % 256),
            ]);
            const files = new Map([["/in.ppm", input], ["/out", new TextEncoder().encode("KEEP")]]);

            const argv = ["/in.ppm", operation, geometry, "-depth", "8", "rgb:/out"];

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            expect(result.stdout).toBe("");
            expect(result.stderr).toBe("");
            const output = files.get("/out")!;
            expect(output.length).toBe(length);
            expect(createHash("sha256").update(output).digest("hex")).toBe(hash);
        });
    }
