import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const input = Uint8Array.from({ length: 48 }, (_, i) => {
    const pixel = Math.floor(i / 4);
    return i % 4 === 3 ? 255 : ([31, 73, 47][i % 4]! * pixel + [20, 80, 13][i % 4]!) % 256;
});

// ImageMagick 7.1.2-35 Q16-HDRI raw RGBA output for the literal magnitude 2.
const cases = [
    { option: "-swirl", length: 48, hash: "90ed9de51bb75b044be40e52a312a671759e58acfdd18ff7ada10f1d2a7d6741" },
    { option: "-implode", length: 48, hash: "f288c74af1aa96d364dec9ec86ce55ad4b0b4761cbe17aee95f841ce91dd6ff7" },
    { option: "-wave", length: 112, hash: "844a31bcf96342ae77b4cb018ddf1b214329d7dcd8651288833d6ecb47929ddc" }
];

    for (const magnitude of ["2", "(2)"]) {
        it.each(cases)(`sync: $option ${magnitude} matches native pixels`, async ({ option, length, hash }) => {
            const files = new Map([["/in.raw", input], ["/out", new TextEncoder().encode("KEEP")]]);

            const args = ["-size", "4x3", "-depth", "8", "rgba:/in.raw", option, magnitude, "-depth", "8", "rgba:/out"];
            const stderr = "";
            const result = runConvertCliSync(args, files);
            expect(result, stderr).toMatchObject({ exitCode: 0 });
            const output = files.get("/out")!;
            expect(output.length).toBe(length);
            expect(createHash("sha256").update(output).digest("hex")).toBe(hash);
        });
    }
