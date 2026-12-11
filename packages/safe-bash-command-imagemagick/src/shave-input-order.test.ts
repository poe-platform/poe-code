import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

    it.each(["before input", "after delete", "after input", "no shave"])(`requires an image at shave (%s, sync)`, async placement => {
        const input = new Uint8Array([...new TextEncoder().encode("P6\n4 3\n255\n"), ...Array.from({ length: 36 }, (_, i) => i * 7)]);
        const keep = new TextEncoder().encode("KEEP");
        const files = new Map([["/in.ppm", input], ["/out", keep]]);

        const args = placement === "before input" ? ["-shave", "1x1", "/in.ppm"]
            : placement === "after delete" ? ["/in.ppm", "+delete", "-shave", "1x1", "/in.ppm"]
            : placement === "after input" ? ["/in.ppm", "-shave", "1x1"] : ["/in.ppm"];
        args.push("PNG32:/out");

        const result = runMagickCliSync(args, files);
        const output = files.get("/out")!;
        const empty = placement === "before input" || placement === "after delete";
        expect.soft(result.exitCode).toBe(empty ? 1 : 0);
        if (empty) {
            expect.soft(result.stderr).toContain("no images found for operation '-shave'");
            expect(output).toEqual(keep);
        } else {
            expect(result.stderr).toBe("");
            // Native ImageMagick 7.1.2-35 Q16-HDRI RGBA8 controls.
            const decoded = decodeImage(output);
            expect([decoded.width, decoded.height]).toEqual(placement === "after input" ? [2, 1] : [4, 3]);
            expect(Buffer.from(decoded.data).toString("hex")).toBe(placement === "after input"
                ? "697077ff7e858cff"
                : "00070eff151c23ff2a3138ff3f464dff545b62ff697077ff7e858cff939aa1ffa8afb6ffbdc4cbffd2d9e0ffe7eef5ff");
        }
    });
