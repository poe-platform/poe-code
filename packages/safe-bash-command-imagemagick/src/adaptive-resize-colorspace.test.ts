import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, using the issue's asymmetric 5x4 PPM.
for (const [space, geometry, digest] of [
    ["HSL", "4x3!", "965140fa24cfcf905fe1dd8c0627d4ff1612657fdf2c9240a437151b5ea815f3"],
    ["Lab", "7x6!", "17acfdc9ac6d8a09a78384b25d23b242a804f94e592ad496238f99abfda1a357"],
    ["HSL", "5x4!", "c9a65f38f3665df178b32e7ef826b9f2be4fea37c0ee7db1c09ef89b9f91427b"],
    ["Lab", "5x4!", "c9a65f38f3665df178b32e7ef826b9f2be4fea37c0ee7db1c09ef89b9f91427b"],
    ["sRGB", "4x3!", "dd50a492c698a2b9519d14ac38de901ab9376ce35694d7458b78552924395086"]
])

    it(`adaptively resizes active ${space} samples to ${geometry} (sync)`, async () => {
        const input = Buffer.concat([Buffer.from("P6\n5 4\n255\n"), Buffer.from(Array.from({ length: 60 }, (_, i) => (i * 53 + 11) % 256))]);
        const files = new Map<string, Uint8Array>([["/im.ppm", input], ["/out", Buffer.from("KEEP")]]);

        const args = ["/im.ppm", "-colorspace", space!, "-adaptive-resize", geometry!, "-colorspace", "sRGB", "-depth", "8", "rgb:/out"];
        const stderr = "";

        const result = runMagickCliSync(args, files);
        expect(result.exitCode, stderr).toBe(0);
        const output = files.get("/out")!;
        expect(createHash("sha256").update(output).digest("hex")).toBe(digest);
    });
