import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI, including the unchanged endpoint and 8-bit controls.

for (const { depth, remove, expected } of [
    { depth: "16", remove: "0,2", expected: "20a133b45555af2f919178f9" },
    { depth: "8", remove: "0,2", expected: "213455af9179" },
    { depth: "16", remove: "1,2", expected: "0d0d1e1e4f4febeb99993d3d" }
])
it(`preserves fractional morph samples (sync, depth=${depth}, delete=${remove})`, async () => {
    const files = new Map([
        ["/a.ppm", Buffer.from("P3\n2 1\n255\n13 30 79 235 153 61\n")],
        ["/b.ppm", Buffer.from("P3\n2 1\n255\n52 73 91 114 137 180\n")],
        ["/out", Buffer.from("KEEP")]
    ]);

    const args = ["/a.ppm", "/b.ppm", "-morph", "1", "-delete", remove, "-endian", "MSB", "-depth", depth, "rgb:/out"];

    const stderr = "";
    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    expect(stderr).toBe("");
    const output = files.get("/out")!;
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
