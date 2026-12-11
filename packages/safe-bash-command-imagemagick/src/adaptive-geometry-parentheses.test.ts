import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// RGB bytes from ImageMagick 7.1.2-35 Q16-HDRI.
for (const [option, expected] of [["-adaptive-sharpen", "40607098a286"], ["-adaptive-blur", "40607077897e"]]) {

        it.each(["2x3", "(2x3)", "(%[option:geometry])"])(`${option} accepts %s (sync)`, async geometry => {
            const files = new Map<string, Uint8Array>();

            const argv = ["xc:#406070", "xc:#809080", "+append", "-set", "option:geometry", "2x3", option!, geometry, "-depth", "8", "rgb:/out"];

            const result = runMagickCliSync(argv, files);
            expect(result.exitCode).toBe(0);
            const output = files.get("/out")!;
            expect(Buffer.from(output).toString("hex")).toBe(expected);
        });

}
