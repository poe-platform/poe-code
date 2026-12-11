import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

for (const count of ["0", "1"])
for (const list of ["empty", "empty group", "single"] as const)
it(`requires an image at morph (sync, count=${count}, ${list})`, async () => {
    const input = new TextEncoder().encode("P3\n2 1\n255\n13 30 79 235 153 61\n");
    const original = new TextEncoder().encode("KEEP");
    const files = new Map([["/a.ppm", input], ["/out", original]]);

    const operation = ["-morph", count];
    const args = [...(list === "empty" ? [...operation, "/a.ppm"] : list === "empty group" ? ["/a.ppm", "(", ...operation, ")"] : ["/a.ppm", ...operation]), "-endian", "MSB", "-depth", "8", "rgb:/out"];

    const result = runMagickCliSync(args, files);
    expect(result.exitCode).toBe(list === "single" ? 0 : 1);
    if (list !== "single") expect((result.stderr)).toContain("no images found for operation '-morph'");
    const output = files.get("/out");
    expect(output).toEqual(list === "single" ? Uint8Array.of(13, 30, 79, 235, 153, 61) : original);
});
