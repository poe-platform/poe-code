import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

for (const option of ["-raise", "+raise"])
it.each(["2x1", "%[fx:w/4]x1", "%[option:band]", "%[option:invalid]"])(`expands ${option} %s before parsing (sync)`, async geometry => {
    const original = new TextEncoder().encode("KEEP");
    const files = new Map([["out", original]]);

    const args = ["-size", "8x6", "xc:#7040b080", "-set", "option:band", "2x1", "-set", "option:invalid", "oops",
        option, geometry, "-crop", "2x2+0+0", "-depth", "8", "rgba:out"];

    const result = runConvertCliSync(args, files);
    const invalid = geometry === "%[option:invalid]";
    expect(result.exitCode, String(result.stderr)).toBe(invalid ? 1 : 0);
    const output = files.get("out")!;
    // Native ImageMagick 7.1.2-35 Q16-HDRI, RGBA8 output.
    expect(Buffer.from(output).toString("hex")).toBe(invalid ? "4b454550" : option === "-raise"
        ? "b39ad5bcb39ad5bc9471c4a09471c4a0" : "3b225d443b225d445330835f5330835f");
});
