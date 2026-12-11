import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI: channel selection limits writes, not region matching.

    for (const method of ["floodfill", "filltoborder"] as const) it.each([
        { channels: ["-channel", "R"], floodfill: "ff406080000000ff20406080", filltoborder: "ff406080ff0000ffff406080" },
        { channels: ["-channel", "Alpha"], floodfill: "20406040000000ff20406080", filltoborder: "204060400000004020406040" },
        { channels: [], floodfill: "ff003040000000ff20406080", filltoborder: "ff003040ff003040ff003040" },
        { channels: ["-channel", "R", "+channel"], floodfill: "ff003040000000ff20406080", filltoborder: "ff003040ff003040ff003040" }
    ])(`sync: color ${method} preserves unselected channels ($channels)`, async ({ channels, ...expected }) => {
        const files = new Map<string, Uint8Array>();

        const argv = ["xc:#20406080", "xc:#000000ff", "xc:#20406080", "+append", ...channels,
            "-fill", "#ff003040", "-draw", `color 0,0 ${method}`, "-depth", "8", "rgba:out"];

        const result = runMagickCliSync(argv, files);
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toBe("");
        const bytes = files.get("out")!;
        expect(Buffer.from(bytes).toString("hex")).toBe(expected[method]);
    });
