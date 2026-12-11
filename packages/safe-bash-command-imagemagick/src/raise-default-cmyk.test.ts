import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

for (const option of ["-raise", "+raise"])
for (const channel of ["", "Default", "K", "R"])
it(`shades default CMYK black ink with ${option}, ${channel || "implicit channels"}, sync`, async () => {
    const files = new Map<string, Uint8Array>();

    const args = ["-size", "3x3", "xc:#345caa80", "-colorspace", "CMYK",
        ...(channel ? ["-channel", channel] : []), option, "1x1",
        "-channel", "K", "-separate", "-depth", "8", "gray:/out"];

    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = files.get("/out")!;
    // Native ImageMagick 7.1.2-35 Q16-HDRI: all border regions and the unchanged center.
    expect(Buffer.from(output).toString("hex")).toBe(channel === "R" ? "55".repeat(9)
        : option === "-raise" ? "a5a5a580553f802d3f" : "2d2d2d3f55803fa580");
});
