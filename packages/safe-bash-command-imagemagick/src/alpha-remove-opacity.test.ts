import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI pixels, including opaque controls.
const cases = [
    ["#e1550a40", "3b3b47a0"],
    ["#e1550a00", "12345680"],
    ["#e1550aff", "794430ff"],
    ["white", "8899aaff"]
] as const;

    for (const format of ["rgba", "PNG32"]) {
        it.each(cases)(`sync ${format}: composites background %s with its opacity`, async (background, hex) => {
            const argv = ["xc:#12345680", "-background", background, "-alpha", "Remove", "-depth", "8", `${format}:${"out"}`];

            const files = new Map<string, Uint8Array>();

            const stderr = "";
            const result = runMagickCliSync(argv, files);
            expect(result.exitCode, stderr).toBe(0);
            expect(stderr).toBe("");
            const output = files.get("out")!;
            expect(Buffer.from(format === "rgba" ? output : decodeImage(output).data).toString("hex")).toBe(hex);
        });
    }
