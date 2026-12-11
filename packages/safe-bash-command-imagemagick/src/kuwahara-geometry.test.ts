import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

    it.each(["0b10", "0o10", "2x0b1", "2x1"])(`sync: validates Kuwahara geometry %s before replacing output`, async geometry => {
        const pixels = Uint8Array.from({ length: 8 * 8 * 3 }, (_, i) => (i * 47 + 19) % 256);
        const input = await sharp(pixels, { raw: { width: 8, height: 8, channels: 3 } }).png().toBuffer();
        const keep = new TextEncoder().encode("KEEP");
        const files = new Map([["/in.png", input], ["/out.png", keep]]);

        const args = ["/in.png", "-kuwahara", geometry, "PNG32:/out.png"];
        let stderr = "";
        const result = runMagickCliSync(args, files);
        const output = files.get("/out.png")!;
        stderr = typeof result.stderr === "string" ? result.stderr : stderr;
        if (geometry === "2x1") {
            expect(result.exitCode, stderr).toBe(0);
            expect(stderr).toBe("");
            const decoded = decodeImage(output);
            expect([decoded.width, decoded.height]).toEqual([8, 8]);
        } else {
            expect(result.exitCode).toBe(1);
            expect(stderr).toContain("invalid argument for option '-kuwahara'");
            expect(stderr).toContain(geometry);
            expect(output).toEqual(keep);
        }
    });
