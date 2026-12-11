import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI reference RGBA8 samples.

for (const direction of ["+append", "-append"])
for (const testCase of [
    { alpha: "discrete", second: false, hex: "b5267382297d3846" },
    { alpha: "associate", second: false, hex: "5c133b82297d3846" },
    { alpha: "discrete", second: true, hex: "b5267382297d3846" },
    { alpha: "off", second: false, hex: "b52673ff297d3846" },
])
it(`sync ${direction}: ${testCase.alpha} on ${testCase.second ? "second" : "first"} frame`, async () => {
    const argv = [
        "(", "xc:#b5267382", ...(!testCase.second ? ["-alpha", testCase.alpha] : []), ")",
        "(", "xc:#297d3846", ...(testCase.second ? ["-alpha", testCase.alpha] : []), ")",
        direction, "-depth", "8", "rgba:/out",
    ];

    const files = new Map<string, Uint8Array>();

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = files.get("/out")!;
    expect(Buffer.from(output).toString("hex")).toBe(testCase.hex);
});
