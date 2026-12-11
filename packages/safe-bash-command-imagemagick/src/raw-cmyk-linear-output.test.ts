import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: direct output quantizes linear RGB before ink conversion.
const cases = [
    { space: "RGB", depth: 8, explicit: false, ink: "bf6300a9" },
    { space: "scRGB", depth: 8, explicit: false, ink: "bf6300a9" },
    { space: "LinearGray", depth: 8, explicit: false, ink: "000000cd" },
    { space: "RGB", depth: 16, explicit: false, ink: "ca6a65350000a9a9" },
    { space: "LinearGray", depth: 16, explicit: false, ink: "000000000000cd3f" },
    { space: "RGB", depth: 8, explicit: true, ink: "ca6500a9" },
    { space: "LinearGray", depth: 8, explicit: true, ink: "000000cc" },
    { space: "RGB", depth: 16, explicit: true, ink: "ca6a65350000a9a9" },
    { space: "LinearGray", depth: 16, explicit: true, ink: "000000000000cd3f" },
    { space: "sRGB", depth: 8, explicit: false, ink: "ca6500a9" },
];

for (const alpha of [false, true])
it.each(cases)(`sync, alpha=${alpha}: $space at $depth bits, explicit CMYK=$explicit`, async ({ space, depth, explicit, ink }) => {
    // Cross the stored raw writer's 512-pixel chunk boundary.
    const width = 1;
    const args = ["-size", `${width}x1`, `xc:#123456${alpha ? "80" : ""}`, "-colorspace", space,
        ...(explicit ? ["-colorspace", "CMYK"] : []), "-depth", String(depth), "-endian", "MSB", `${alpha ? "cmyka" : "cmyk"}:-`];

    const stdout: Uint8Array[] = [];

    const result = runMagickCliSync(args, new Map());
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(stdout);
    expect(Buffer.from(bytes).toString("hex")).toBe((ink + (alpha ? "80".repeat(depth / 8) : "")).repeat(width));
});
