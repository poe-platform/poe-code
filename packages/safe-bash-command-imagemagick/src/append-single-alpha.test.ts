import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick activates alpha for transparent append backgrounds, even without padding.

for (const direction of ["-append", "+append"])
for (const background of ["none", "white"])
for (const separate of [false, true])
for (const inactive of [false, true])
it(`sync ${direction}: single image, ${background}, separate=${separate}, inactive=${inactive}`, async () => {

    const files = new Map<string, Uint8Array>();
    const argv = [...(inactive ? ["xc:#ff000080", "-alpha", "off"] : ["xc:red"]), "-background", background, direction,
        ...(separate ? ["-separate"] : []),
        "-format", separate ? "%wx%h;" : "%[channels]|%[opaque]", "info:/out"];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const bytes = files.get("/out")!;
    expect(new TextDecoder().decode(bytes)).toBe(separate
        ? "1x1;".repeat(background === "none" ? 4 : 3)
        : background === "none" ? "srgba 4.0|True" : "srgb  3.0|True");
});
