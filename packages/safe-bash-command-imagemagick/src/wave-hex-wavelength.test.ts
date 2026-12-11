import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

const input = Buffer.concat([
    Buffer.from("P6\n7 5\n255\n"),
    Buffer.from(Array.from({ length: 105 }, (_, i) => (13 * i + 9) % 256)),
]);

    it.each(["2x16", "2x0x10"])(`sync: reads wave wavelength %s`, async geometry => {
        const files = new Map<string, Uint8Array>([["/in.ppm", input]]);

        const args = ["/in.ppm", "-wave", geometry, "-depth", "8", "rgb:/out.raw"];
        const result = runConvertCliSync(args, files);
        expect(result).toMatchObject({ exitCode: 0 });
        const output = files.get("/out.raw")!;
        expect(output).toHaveLength(189);
        // Native ImageMagick 7.1.2-35 Q16-HDRI raw 8-bit RGB output.
        expect(createHash("sha256").update(output).digest("hex"))
            .toBe("f5d431222b0beff1209341c46a97b9dec746bea7dac1972e4de7588cb5dd9062");
    });
