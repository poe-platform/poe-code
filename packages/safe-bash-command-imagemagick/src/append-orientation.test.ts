import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

for (const direction of ["-append", "+append"])
for (const single of [false, true])
for (const oriented of [false, true])
it(`sync: ${direction} retains orientation (${single ? "single" : "multiple"}, ${oriented})`, async () => {

    const files = new Map<string, Uint8Array>();
    const source = ["(", "-size", "2x1", "xc:#2060b080", ")",
        ...(single ? [] : ["(", "-size", "1x2", "xc:#c04020ed", ")"]),
        ...(oriented ? ["-orient", "RightTop"] : []), direction];
    for (const autoOrient of [false, true]) {

        files.set("/out", new TextEncoder().encode("KEEP"));
        const args = [...source, ...(autoOrient ? ["-auto-orient"] : []), "-format",
            autoOrient ? "%wx%h" : "%[orientation]", "info:/out"];
        const stderr = "";
        const result = runMagickCliSync(args, files);
        expect(result.exitCode).toBe(0);
        expect(stderr).toBe("");
        const output = files.get("/out")!;
        const [width, height] = single ? [2, 1] : direction === "-append" ? [2, 3] : [3, 2];
        expect(new TextDecoder().decode(output)).toBe(autoOrient
            ? oriented ? `${height}x${width}` : `${width}x${height}`
            : oriented ? "RightTop" : "Undefined");
    }
});
