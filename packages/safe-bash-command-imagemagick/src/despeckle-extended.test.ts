import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

it.each([
    ["110%", "22305070"],
    ["-70%", "42507090"],
])(`preserves extended-range %s samples through despeckle (sync)`, async (offset, expected) => {

    const files = new Map<string, Uint8Array>();
    const argv = ["xc:#32406080", "-evaluate", "Add", offset!, "-despeckle", "-evaluate", "Subtract", offset!, "-depth", "8", "rgba:/out"];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = files.get("/out")!;
    // Native ImageMagick 7.1.2-35 Q16-HDRI, including samples above white and below zero in RGB and alpha.
    expect(Buffer.from(output).toString("hex")).toBe(expected);
});
