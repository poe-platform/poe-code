import { expect, it } from "vitest";
import { encodeImage } from "@poe-code/image-ast/portable";

import { runMagickCliSync } from "./index.js";

    it(`preserves MIFF frame timing, disposal and loops in sync`, async () => {
        const input = encodeImage({ width: 1, height: 1, format: "png", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false,
            data: Uint8Array.of(18, 52, 86, 255) }, { format: "png" }).data;
        const files = new Map([["rgb.png", input]]);

        const args = ["-delay", "7", "-dispose", "Background", "rgb.png", "-delay", "19", "-dispose", "Previous", "rgb.png", "-loop", "3", "-write", "first.miff", "out.miff"];
        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        for (const path of ["first.miff", "out.miff"]) {
            const bytes = files.get(path)!;
            const headers = new TextDecoder().decode(bytes);
            expect(headers).toContain("delay=7\n");
            expect(headers).toContain("delay=19\n");
            expect(headers.split("iterations=3")).toHaveLength(3);
            expect(headers).toContain("dispose=Background\n");
            expect(headers).toContain("dispose=Previous\n");

        }
    });
