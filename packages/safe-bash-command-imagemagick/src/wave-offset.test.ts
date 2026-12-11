import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI: an offset after x leaves wavelength unset.

    it.each(["2x+5", "2x"])(`sync: preserves wave geometry %s`, async geometry => {
        const input = Buffer.concat([
            Buffer.from("P6\n7 5\n255\n"),
            Buffer.from(Array.from({ length: 105 }, (_, i) => (13 * i + 9) % 256)),
        ]);
        const files = new Map([["/in.ppm", input]]);

        const argv = ["/in.ppm", "-wave", geometry, "-depth", "8", "rgb:/out.raw"];
        const result = runConvertCliSync(argv, files);
        expect(result).toMatchObject({ exitCode: 0 });
        const output = files.get("/out.raw")!;
        expect(output).toHaveLength(189);
        expect(createHash("sha256").update(output).digest("hex"))
            .toBe("850ba917f6027ac518b08bb44b5823590c45b027ab1354e4acd717bb025eb771");
    });
