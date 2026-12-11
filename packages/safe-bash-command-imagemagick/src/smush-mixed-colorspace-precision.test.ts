import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI, complete RGBA16 output in MSB order.

for (const direction of ["+smush", "-smush"])
it.each([
    { space: "RGB", background: "#aabbcc40", rgba: "581b406c4dd0a0801cc7c729fbf47060" },
    { space: "RGB", background: "none", rgba: "12153434565680800000ffffffff4040" },
    { space: "Lab", background: "#aabbcc40", rgba: "581b406c4dd0a080fbce71bf1ab67060" },
])(`sync ${direction}: preserves Lab/$space precision over $background`, async ({ space, background, rgba }) => {

    const files = new Map<string, Uint8Array>();
    const argv = [
        "(", "-size", "1x1", "xc:#12345680", "-colorspace", "Lab", ")",
        "(", "-size", "1x1", "xc:#e8742840", "-colorspace", space, ")",
        "-background", background, direction, "0", "-depth", "16", "-endian", "MSB", "rgba:/out"
    ];

    const result = runConvertCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = files.get("/out")!;
    expect(Buffer.from(output).toString("hex")).toBe(rgba);
});
