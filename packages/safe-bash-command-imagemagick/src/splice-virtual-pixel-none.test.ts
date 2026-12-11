import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

    it.each(["None", "none", "Transparent"])(`matches native transparent splice pixels with %s (sync)`, async method => {
        const input = Uint8Array.from([...new TextEncoder().encode("P6\n4 3\n255\n"),
            ...Array.from({ length: 36 }, (_, i) => (13 * i + 9) % 256)]);
        const files = new Map([["/in.ppm", input]]);

        const argv = ["/in.ppm", "-seed", "123", "-background", "#cc1177", "-virtual-pixel", method,
            "-splice", "2x2-2-2", "-depth", "8", "-write", "rgba:/out",
            "-format", "%wx%h|%[virtual-pixel]|%[option:virtual-pixel]", "info:/info"];

        const result = runConvertCliSync(argv, files);
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);

        const output = files.get("/out")!;
        const info = files.get("/info")!;
        expect(new TextDecoder().decode(info)).toBe(`6x5|${method}|${method}`);
        expect(output).toHaveLength(120);
        expect(Array.from(output.subarray(0, 4))).toEqual([0, 0, 0, 0]);
        expect(Array.from(output.subarray(16, 20))).toEqual([0, 0, 0, 0]);
        // Native ImageMagick 7.1.2-35 Q16-HDRI, including the Transparent control.
        expect(createHash("sha256").update(output).digest("hex"))
            .toBe("1bbcb2ccfff01bb6394970a293c69675549c5070cc19e14c15c68b52c31164a2");
    });
