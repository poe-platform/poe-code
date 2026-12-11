import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

for (const option of ["-raise", "+raise"])
it.each(["2:1", "2x1"])(`renders native bevel pixels for ${option} %s, sync`, async geometry => {
    const original = new TextEncoder().encode("KEEP");
    const files = new Map([["out", original]]);

    const args = ["-size", "8x6", "xc:#7040b080", "-set", "option:band", "2x1", option, geometry, "-crop", "2x2+0+0", "-depth", "8", "rgba:out"];

    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = files.get("out")!;
    // Native ImageMagick 7.1.2-35 Q16-HDRI, including alpha shading.
    expect(Buffer.from(output).toString("hex")).toBe(option === "-raise"
        ? "b39ad5bcb39ad5bc9471c4a09471c4a0" : "3b225d443b225d445330835f5330835f");
});
